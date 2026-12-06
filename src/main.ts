import 'leaflet/dist/leaflet.css';
import './styles.css';
import L from 'leaflet';
import { Store, type Mode } from './app/store';
import type { LatLng } from './geo/geometry';
import { GpxError, parseGpx } from './gpx/parse';
import { baseLayers, PATH_MIN_ZOOM, PathOverlay } from './map/layers';
import { RouteLayer } from './map/routeLayer';
import {
  acceptSegment,
  appendAnchor,
  deleteAnchor,
  deleteRange,
  emptyRoute,
  insertAnchor,
  isLoop,
  moveAnchor,
  pendingSnap,
  replaceRangeWithTrace,
  replaceSegment,
  reverseRoute,
  routeFromPoints,
  routeLine,
  setSegmentMode,
  setStart,
  snapAll,
  snapRange,
  straightenRange,
  translateRange,
} from './model/route';
import { PathStore } from './paths/overpass';
import { PROFILES, Router } from './routing/brouter';
import { Snapper } from './routing/snapper';
import { $, button, h, km, toast, type Action } from './ui/dom';
import { baseName, exportGpx, readFile } from './ui/fileIO';
import { Panel } from './ui/panel';

const POINT_SNAP_M = 25;

const store = new Store();
const paths = new PathStore();
const router = new Router();

// ---------- map ----------
const map = L.map('map', { zoomControl: false, attributionControl: true, tapHold: true }).setView([52.0, 0.9], 11);
L.control.zoom({ position: 'bottomright' }).addTo(map);
L.control.scale({ position: 'bottomright', imperial: true }).addTo(map);

// Keep Leaflet's idea of the map size in step with the layout (fonts loading, phone toolbars, etc).
new ResizeObserver(() => map.invalidateSize({ pan: false })).observe($('map'));
void document.fonts?.ready.then(() => map.invalidateSize({ pan: false }));

const pathOverlay = new PathOverlay(paths);
let layerControl: L.Control.Layers | null = null;
let currentBase: L.TileLayer | null = null;

const routeLayer = new RouteLayer(map, {
  onAnchorDragEnd: (i, p, free) => {
    store.selectedAnchor = i;
    store.commit(moveAnchor(store.route, i, free ? p : snapPoint(p)));
  },
  onAnchorClick: (i, at) => anchorClicked(i, at),
  onAnchorDelete: (i) => {
    if (store.mode === 'range') return;
    store.commit(deleteAnchor(store.route, i));
    map.closePopup();
  },
  onSegmentClick: (i, at) => segmentClicked(i, at),
  onRangeMove: (dLat, dLon) => {
    const r = store.range;
    if (!r || r.b === null) return;
    store.commit(translateRange(store.route, r.a, r.b, dLat, dLon));
  },
});

function setupLayers(): void {
  const bases = baseLayers(store.settings.osKey);
  const preferred = localStorage.getItem('gpxfixer.base') ?? 'Street map';
  if (currentBase) map.removeLayer(currentBase);
  currentBase = bases[preferred] ?? bases['Street map'];
  currentBase.addTo(map);
  layerControl?.remove();
  layerControl = L.control
    .layers(
      bases,
      {
        'Footpaths & bridleways': pathOverlay.group,
        'Original route': routeLayer.ghost,
        'My recording': routeLayer.reference,
      },
      { position: 'topright', collapsed: true },
    )
    .addTo(map);
  if (!map.hasLayer(pathOverlay.group)) pathOverlay.group.addTo(map);
  if (!map.hasLayer(routeLayer.ghost)) routeLayer.ghost.addTo(map);
  if (!map.hasLayer(routeLayer.reference)) routeLayer.reference.addTo(map);
}
map.on('baselayerchange', (e: L.LayersControlEvent) => {
  currentBase = e.layer as L.TileLayer;
  localStorage.setItem('gpxfixer.base', e.name);
});
setupLayers();

// ---------- footpath data ----------
let pathsTimer: number | undefined;
function loadVisiblePaths(): void {
  window.clearTimeout(pathsTimer);
  const zoomedIn = map.getZoom() >= PATH_MIN_ZOOM;
  $('zoom-hint').hidden = zoomedIn || !map.hasLayer(pathOverlay.group);
  if (!zoomedIn) return;
  pathsTimer = window.setTimeout(() => {
    const b = map.getBounds();
    paths
      .load(b.getSouth(), b.getWest(), b.getNorth(), b.getEast())
      .then((added) => pathOverlay.add(added))
      .catch(() => pathsUnavailable());
  }, 250);
}
map.on('moveend overlayadd', loadVisiblePaths);

let warnedPaths = false;
function pathsUnavailable(): void {
  if (warnedPaths) return;
  warnedPaths = true;
  toast('The footpath overlay is unavailable right now (the free server is busy). Snapping still works.', 'info', 6000);
}

function loadPathsAround(points: LatLng[]): void {
  if (points.length === 0) return;
  const b = L.latLngBounds(points.map((p) => [p.lat, p.lon] as L.LatLngTuple)).pad(0.05);
  paths
    .load(b.getSouth(), b.getWest(), b.getNorth(), b.getEast(), 30)
    .then((added) => pathOverlay.add(added))
    .catch(() => {
      /* overlay is a nice-to-have; snapping still works through the router */
    });
}

function snapPoint(p: LatLng): LatLng {
  if (!store.settings.snapPoints) return p;
  return paths.nearest(p, POINT_SNAP_M)?.point ?? p;
}

// ---------- snapping ----------
const snapper = new Snapper(
  router,
  () => store.route,
  (r) => store.replace(r),
  () => store.settings.profile,
);

// ---------- rendering ----------
const panel = new Panel(store, {
  show: (i) => showSegment(i),
  keep: (i) => store.commit(acceptSegment(store.route, i)),
  straight: (i) => store.commit(setSegmentMode(store.route, i, 'straight')),
  addVia: (i) => addViaPoint(i),
  retry: (i) => store.commit(replaceSegment(store.route, i, pendingSnap(store.route.anchors[i], store.route.anchors[i + 1]))),
});

let saveTimer: number | undefined;
store.subscribe((reason) => {
  const r = store.route;
  routeLayer.render(r, store.mode, store.range, store.selectedAnchor);
  if (reason === 'load') {
    routeLayer.renderGhost(r.original);
    routeLayer.renderReference(store.reference?.points ?? null);
  }
  panel.render();
  renderChrome();
  if (reason !== 'view') snapper.sync();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => store.saveSession(), 600);
});

function renderChrome(): void {
  const has = store.hasRoute;
  $('empty').hidden = has || store.mode === 'draw';
  const nameInput = $<HTMLInputElement>('route-name');
  if (document.activeElement !== nameInput) nameInput.value = has ? store.route.name : '';
  $<HTMLButtonElement>('undo-btn').disabled = !store.history.canUndo;
  $<HTMLButtonElement>('redo-btn').disabled = !store.history.canRedo;
  $<HTMLButtonElement>('export-btn').disabled = store.route.anchors.length < 2;
  $<HTMLButtonElement>('snap-all-btn').disabled = !store.route.segments.some(
    (s) => s.mode === 'straight' || s.status === 'failed',
  );
  $('card').hidden = !has && !store.reference;
  document.querySelectorAll<HTMLButtonElement>('#modebar button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === store.mode));
  });
  $('modebar').hidden = !has && store.mode !== 'draw';
  ($('map').parentElement as HTMLElement).dataset.mode = store.mode;
  renderRangeBar();
}

function renderRangeBar(): void {
  const bar = $('rangebar');
  const range = store.range;
  bar.hidden = store.mode !== 'range';
  if (bar.hidden) return;
  const text = $('range-text');
  const btns = bar.querySelectorAll<HTMLButtonElement>('[data-range]');
  if (!range) {
    text.innerHTML = '<b>Select section:</b> tap the point where the section starts.';
  } else if (range.b === null) {
    text.innerHTML = '<b>Now tap the point where it ends.</b>';
  } else {
    const [a, b] = range.a < range.b ? [range.a, range.b] : [range.b, range.a];
    const len = store.route.segments.slice(a, b).reduce((d, s) => d + lineLengthOf(s.geometry), 0);
    text.innerHTML = `<b>${b - a} section${b - a === 1 ? '' : 's'} selected</b> (${km(len)}). Drag the yellow handle to move it.`;
  }
  btns.forEach((btn) => {
    const act = btn.dataset.range;
    btn.disabled = act !== 'clear' && (!range || range.b === null);
    if (act === 'recording') btn.hidden = !store.reference;
  });
}

function lineLengthOf(pts: LatLng[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += map.distance([pts[i - 1].lat, pts[i - 1].lon], [pts[i].lat, pts[i].lon]);
  return d;
}

// ---------- interactions ----------
function popup(at: L.LatLng, title: string, note: string | null, actions: Action[]): void {
  const el = h(
    'div',
    { class: 'pop' },
    h('h3', { textContent: title }),
    note ? h('p', { textContent: note }) : null,
    h(
      'div',
      { class: 'acts' },
      ...actions.map((a) =>
        button({
          ...a,
          run: () => {
            map.closePopup();
            a.run();
          },
        }),
      ),
    ),
  );
  L.popup({ closeButton: true, autoPanPadding: [20, 20] }).setLatLng(at).setContent(el).openOn(map);
}

function anchorClicked(i: number, at: L.LatLng): void {
  const r = store.route;
  if (store.mode === 'range') {
    const range = store.range;
    if (!range || range.b !== null) store.setRange({ a: i, b: null });
    else if (range.a !== i) store.setRange({ a: range.a, b: i });
    return;
  }
  store.selectedAnchor = i;
  store.emit('view');
  const last = r.anchors.length - 1;
  const actions: Action[] = [
    { label: 'Delete this point', run: () => store.commit(deleteAnchor(store.route, i)), kind: 'danger' },
    {
      label: 'Select a section from here',
      run: () => {
        store.setMode('range');
        store.setRange({ a: i, b: null });
      },
    },
  ];
  if (isLoop(r) && i > 0 && i < last) {
    actions.push({ label: 'Start the walk here', run: () => store.commit(setStart(store.route, i)) });
  }
  if (i === 0 || i === last) {
    actions.push({ label: 'Reverse the direction', run: () => store.commit(reverseRoute(store.route)) });
  }
  const title = i === 0 ? 'Start' : i === last ? (isLoop(r) ? 'Finish (same as start)' : 'Finish') : `Point ${i + 1}`;
  popup(at, title, null, actions);
}

function segmentClicked(i: number, at: L.LatLng): void {
  if (store.mode === 'range') return;
  if (store.mode === 'draw') {
    drawAt({ lat: at.lat, lon: at.lng });
    return;
  }
  const seg = store.route.segments[i];
  const actions: Action[] = [
    {
      label: 'Add a point here',
      run: () => {
        const { route, index } = insertAnchor(store.route, i, { lat: at.lat, lon: at.lng });
        store.selectedAnchor = index;
        store.commit(route);
        toast('Point added. Drag it to reshape the route.');
      },
    },
  ];
  if (seg.status === 'flagged') actions.unshift({ label: 'Keep this route', run: () => panel_keep(i), kind: 'primary' });
  if (seg.mode !== 'snapped' || seg.status === 'failed')
    actions.push({ label: 'Follow the paths', run: () => store.commit(setSegmentMode(store.route, i, 'snapped')) });
  if (seg.mode !== 'straight')
    actions.push({ label: 'Use a straight line', run: () => store.commit(setSegmentMode(store.route, i, 'straight')) });
  const describe: Record<string, string> = {
    pending: 'Finding the paths…',
    flagged: `Check this: ${seg.note ?? ''}`,
    failed: `Couldn’t find a path: ${seg.note ?? ''}`,
  };
  const modeText = { straight: 'Straight line', snapped: 'Follows paths', recording: 'From a recording' }[seg.mode];
  popup(at, `Section ${i + 1} · ${modeText}`, describe[seg.status] ?? null, actions);
}

function panel_keep(i: number): void {
  store.commit(acceptSegment(store.route, i));
}

function showSegment(i: number): void {
  const seg = store.route.segments[i];
  if (!seg) return;
  routeLayer.fitTo(seg.geometry.concat([store.route.anchors[i], store.route.anchors[i + 1]]));
}

/** Puts a new point in the middle of a section (both halves follow paths) for the user to drag. */
function addViaPoint(i: number): void {
  const r = store.route;
  const a = r.anchors[i];
  const b = r.anchors[i + 1];
  const mid = snapPoint({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });
  const anchors = [...r.anchors.slice(0, i + 1), mid, ...r.anchors.slice(i + 1)];
  const segments = [...r.segments.slice(0, i), pendingSnap(a, mid), pendingSnap(mid, b), ...r.segments.slice(i + 1)];
  store.selectedAnchor = i + 1;
  store.commit({ ...r, anchors, segments });
  showSegment(i);
  toast('Drag the new point onto the path the route should take.');
}

function drawAt(p: LatLng): void {
  store.commit(appendAnchor(store.route, snapPoint(p), store.settings.autoSnap));
}

map.on('click', (e: L.LeafletMouseEvent) => {
  if (store.mode === 'draw') drawAt({ lat: e.latlng.lat, lon: e.latlng.lng });
  else if (store.selectedAnchor !== null) {
    store.selectedAnchor = null;
    store.emit('view');
  }
});

document.querySelectorAll<HTMLButtonElement>('#modebar button').forEach((b) =>
  b.addEventListener('click', () => {
    const mode = b.dataset.mode as Mode;
    store.setMode(mode);
    if (mode === 'draw') {
      if (!store.hasRoute) loadVisiblePaths();
      toast(store.hasRoute ? 'Tap the map to add points to the end of the route.' : 'Tap the map to place the start.');
    }
  }),
);

$('rangebar').addEventListener('click', (e) => {
  const act = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-range]')?.dataset.range;
  const range = store.range;
  if (!act) return;
  if (act === 'clear') {
    store.setMode('edit');
    return;
  }
  if (!range || range.b === null) return;
  const r = store.route;
  switch (act) {
    case 'snap':
      store.commit(snapRange(r, range.a, range.b));
      break;
    case 'straight':
      store.commit(straightenRange(r, range.a, range.b));
      break;
    case 'delete': {
      const [a, b] = range.a < range.b ? [range.a, range.b] : [range.b, range.a];
      store.range = null;
      store.commit(deleteRange(r, a, b, store.settings.autoSnap));
      toast('Section cut out. Undo with Ctrl+Z.');
      break;
    }
    case 'recording': {
      if (!store.reference) return;
      const out = replaceRangeWithTrace(r, range.a, range.b, store.reference.points);
      if (!out) {
        toast('Your recording doesn’t pass near both ends of this section.', 'error');
        return;
      }
      store.range = null;
      store.commit(out);
      break;
    }
  }
});

// ---------- files ----------
async function openRouteFile(file: File): Promise<void> {
  try {
    const g = parseGpx(await readFile(file), baseName(file.name));
    if (store.dirty && store.hasRoute && !confirm(`Replace “${store.route.name}”? Your changes haven’t been exported.`)) return;
    const route = routeFromPoints(g.name, g.points);
    store.reference = null;
    store.load(route);
    routeLayer.fitTo(route.anchors);
    loadPathsAround(route.anchors);
    const dense = route.segments.some((s) => s.mode === 'recording');
    toast(
      dense
        ? `Opened “${g.name}”. It’s a detailed track, so it’s been kept as recorded.`
        : `Opened “${g.name}” with ${route.anchors.length} points. Press “Snap all to paths” to fix it.`,
      'info',
      5000,
    );
  } catch (e) {
    toast(e instanceof GpxError ? e.message : 'Couldn’t open that file.', 'error', 5000);
  }
}

async function openRecordingFile(file: File): Promise<void> {
  try {
    const g = parseGpx(await readFile(file), baseName(file.name));
    store.reference = { name: g.name, points: g.points };
    routeLayer.renderReference(g.points);
    if (!map.hasLayer(routeLayer.reference)) routeLayer.reference.addTo(map);
    if (!store.hasRoute) routeLayer.fitTo(g.points);
    store.emit('view');
    toast(`Showing your recording “${g.name}” in orange. Select a section to copy it from the recording.`, 'info', 5000);
  } catch (e) {
    toast(e instanceof GpxError ? e.message : 'Couldn’t open that file.', 'error', 5000);
  }
}

const openInput = $<HTMLInputElement>('open-input');
const recInput = $<HTMLInputElement>('recording-input');
// iOS doesn't recognise .gpx as a file type and greys the files out if we filter, so don't filter there.
if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  openInput.removeAttribute('accept');
  recInput.removeAttribute('accept');
}
$('open-btn').addEventListener('click', () => openInput.click());
$('empty-open').addEventListener('click', () => openInput.click());
$('recording-btn').addEventListener('click', () => recInput.click());
openInput.addEventListener('change', () => {
  const f = openInput.files?.[0];
  if (f) void openRouteFile(f);
  openInput.value = '';
});
recInput.addEventListener('change', () => {
  const f = recInput.files?.[0];
  if (f) void openRecordingFile(f);
  recInput.value = '';
});
$('empty-draw').addEventListener('click', () => {
  store.load(emptyRoute('New route'));
  store.setMode('draw');
  loadVisiblePaths();
  toast('Zoom to where the walk starts, then tap the map to place points.');
});

$('export-btn').addEventListener('click', async () => {
  const r = store.route;
  const pending = r.segments.filter((s) => s.status === 'pending').length;
  const toCheck = r.segments.filter((s) => s.status === 'flagged').length;
  if (pending && !confirm(`${pending} section(s) are still being snapped. Export anyway?`)) return;
  if (toCheck && !confirm(`${toCheck} section(s) still need checking. Export anyway?`)) return;
  const res = await exportGpx(r.name, routeLine(r));
  if (res !== 'cancelled') {
    store.dirty = false;
    store.saveSession();
    toast(res === 'shared' ? 'Exported.' : `Exported “${r.name} (fixed).gpx” to your downloads.`);
  }
});

$('snap-all-btn').addEventListener('click', () => {
  store.commit(snapAll(store.route));
  loadPathsAround(store.route.anchors);
});
$('undo-btn').addEventListener('click', () => store.undo());
$('redo-btn').addEventListener('click', () => store.redo());

const nameInput = $<HTMLInputElement>('route-name');
nameInput.addEventListener('change', () => {
  const name = nameInput.value.trim();
  if (name && name !== store.route.name) store.commit({ ...store.route, name });
});
nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && nameInput.blur());

// drag & drop
const stage = $('map').parentElement as HTMLElement;
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  stage.classList.add('drop-target');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) stage.classList.remove('drop-target');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  stage.classList.remove('drop-target');
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  // A dropped file becomes the recording when a route is already open and the user holds Shift.
  if (e.shiftKey && store.hasRoute) void openRecordingFile(f);
  else void openRouteFile(f);
});

// ---------- settings ----------
const dlg = $<HTMLDialogElement>('settings');
const profileSel = $<HTMLSelectElement>('set-profile');
profileSel.append(...PROFILES.map((p) => h('option', { value: p.id, textContent: p.label })));
$('settings-btn').addEventListener('click', () => {
  $<HTMLInputElement>('set-autosnap').checked = store.settings.autoSnap;
  $<HTMLInputElement>('set-snappoints').checked = store.settings.snapPoints;
  profileSel.value = store.settings.profile;
  $<HTMLInputElement>('set-oskey').value = store.settings.osKey;
  dlg.showModal();
});
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'save') return;
  const osKey = $<HTMLInputElement>('set-oskey').value.trim();
  const keyChanged = osKey !== store.settings.osKey;
  store.saveSettings({
    autoSnap: $<HTMLInputElement>('set-autosnap').checked,
    snapPoints: $<HTMLInputElement>('set-snappoints').checked,
    profile: profileSel.value,
    osKey,
  });
  if (keyChanged) {
    setupLayers();
    if (osKey) toast('OS map added. Choose it from the layers button (top right).');
  }
});

// ---------- keyboard ----------
window.addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).closest('input, select, textarea, dialog');
  if (typing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault();
    store.undo();
  } else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault();
    store.redo();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && store.selectedAnchor !== null) {
    e.preventDefault();
    const i = store.selectedAnchor;
    store.selectedAnchor = null;
    map.closePopup();
    store.commit(deleteAnchor(store.route, i));
  } else if (e.key === 'Escape') {
    map.closePopup();
    if (store.mode !== 'edit') store.setMode('edit');
  }
});

window.addEventListener('beforeunload', (e) => {
  store.saveSession();
  if (store.dirty && store.hasRoute) e.preventDefault();
});

// ---------- start ----------
if (store.restoreSession()) {
  routeLayer.fitTo(store.route.anchors);
  loadPathsAround(store.route.anchors);
  toast(`Carried on from where you left off: “${store.route.name}”.`);
} else {
  store.emit('load');
}

// Test hook for automated checks (harmless in production).
(window as unknown as { __gpxFixer: unknown }).__gpxFixer = { store, map, paths };
