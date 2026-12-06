import 'leaflet/dist/leaflet.css';
import './styles.css';
import L from 'leaflet';
import { Store, type Mode } from './app/store';
import { setupWalking } from './app/walking';
import type { LatLng } from './geo/geometry';
import { optimizableRuns, optimizePoints, type OptimizeResult } from './routing/optimize';
import { GpxError, parseGpx } from './gpx/parse';
import { baseLayers, createPanes, PATH_MIN_ZOOM, PATH_STYLE, PathOverlay } from './map/layers';
import { RouteLayer } from './map/routeLayer';
import { RouteMarkers } from './map/markers';
import {
  addWaypoint,
  newWaypointId,
  removeWaypoint,
  updateWaypoint,
  gpxWaypoints,
  importWaypoints,
  waypointsOf,
  WAYPOINT_TYPES,
  type Waypoint,
  type WaypointType,
} from './model/waypoints';
import {
  acceptSegment,
  applyOptimized,
  appendAnchor,
  deleteAnchor,
  deleteRange,
  emptyRoute,
  insertAnchor,
  isLoop,
  joinRoutes,
  moveAnchor,
  pendingSnap,
  replaceRangeWithTrace,
  replaceSegment,
  reverseRoute,
  routeFromPoints,
  routeFromWalk,
  routeLine,
  setSegmentMode,
  setStart,
  snapAll,
  snapRange,
  straightenRange,
  translateRange,
  type Route,
} from './model/route';
import { PathStore, type LoadResult } from './paths/overpass';
import { RIGHTS_OF_WAY, routeCoverage, type RightOfWay } from './paths/coverage';
import { defaultTileCache } from './paths/tileCache';
import { PROFILES, Router } from './routing/brouter';
import { ElevationService } from './elevation/elevation';
import { kv } from './storage/db';
import { Library, newRouteId, type RouteRecord } from './library/library';
import { GpxFolder } from './library/folder';
import { setupLibraryPanel } from './ui/libraryPanel';
import { Snapper } from './routing/snapper';
import { $, button, dist, getUnits, h, setUnits, toast, type Action } from './ui/dom';
import { baseName, exportGpx, fixedFileName, gpxText, readFile } from './ui/fileIO';
import { Panel } from './ui/panel';

const POINT_SNAP_M = 25;

const store = new Store();
const paths = new PathStore({ cache: defaultTileCache() });
const router = new Router();

// ---------- map ----------
const map = L.map('map', { zoomControl: false, attributionControl: true, tapHold: true }).setView([52.0, 0.9], 11);
L.control.zoom({ position: 'bottomright' }).addTo(map);
setUnits(store.settings.units);
let scale: L.Control.Scale | null = null;
function renderScale(): void {
  scale?.remove();
  const mi = store.settings.units === 'mi';
  scale = L.control.scale({ position: 'bottomright', imperial: mi, metric: !mi }).addTo(map);
}
renderScale();
createPanes(map);

// Keep Leaflet's idea of the map size in step with the layout (fonts loading, phone toolbars, etc).
new ResizeObserver(() => map.invalidateSize({ pan: false })).observe($('map'));
void document.fonts?.ready.then(() => map.invalidateSize({ pan: false }));

const pathOverlay = new PathOverlay();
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
  onWaypointClick: (id) => {
    const w = waypointsOf(store.route).find((x) => x.id === id);
    if (w) void editWaypoint(w);
  },
  onWaypointMove: (id, p) => store.commit(updateWaypoint(store.route, id, { lat: p.lat, lon: p.lon })),
});

const markers = new RouteMarkers();
/** Overlays you've switched off, remembered between visits. */
const OVERLAYS_KEY = 'gpxfixer.overlaysOff';
const overlaysOff = new Set<string>(JSON.parse(localStorage.getItem(OVERLAYS_KEY) ?? '[]') as string[]);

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
        'Distance markers': markers.distance,
        'Direction arrows': markers.arrows,
      },
      { position: 'topright', collapsed: true },
    )
    .addTo(map);
  if (!map.hasLayer(pathOverlay.group)) pathOverlay.group.addTo(map);
  if (!map.hasLayer(routeLayer.ghost)) routeLayer.ghost.addTo(map);
  if (!map.hasLayer(routeLayer.reference)) routeLayer.reference.addTo(map);
  if (!overlaysOff.has('Distance markers')) markers.distance.addTo(map);
  if (!overlaysOff.has('Direction arrows')) markers.arrows.addTo(map);
  // Keep the location buttons below the layers button.
  const loc = document.querySelector('.loc-ctl');
  loc?.parentElement?.append(loc);
}
map.on('overlayadd overlayremove', (ev) => {
  const e = ev as L.LayersControlEvent;
  if (e.type === 'overlayadd') overlaysOff.delete(e.name);
  else overlaysOff.add(e.name);
  localStorage.setItem(OVERLAYS_KEY, JSON.stringify([...overlaysOff]));
});
map.on('baselayerchange', (e: L.LayersControlEvent) => {
  currentBase = e.layer as L.TileLayer;
  localStorage.setItem('gpxfixer.base', e.name);
});
setupLayers();

// ---------- footpath data ----------
let pathsTimer: number | undefined;
let batchTotal = 0;
let downloading = 0;

/** The chip at the top of the map: download progress, or a hint to zoom in. */
function renderPathsChip(): void {
  const chip = $('zoom-hint');
  if (downloading > 0) {
    chip.hidden = false;
    chip.textContent = `Loading footpaths… ${batchTotal - downloading + 1} of ${batchTotal} areas`;
  } else {
    chip.hidden = map.getZoom() >= PATH_MIN_ZOOM || !map.hasLayer(pathOverlay.group);
    chip.textContent = 'Zoom in to see footpaths';
  }
}
paths.onProgress = (n) => {
  downloading = n;
  batchTotal = n === 0 ? 0 : Math.max(batchTotal, n);
  renderPathsChip();
};
paths.onTile = (ways) => {
  pathOverlay.add(ways);
  pathsChanged();
};
paths.onUpdate = () => {
  pathOverlay.reset(paths.all);
  pathsChanged();
};

function pathsLoaded(r: LoadResult): void {
  if (r.failed) pathsUnavailable();
}

let pathsInfoTimer: number | undefined;
function pathsChanged(): void {
  scheduleCoverage();
  window.clearTimeout(pathsInfoTimer);
  pathsInfoTimer = window.setTimeout(renderPathsInfo, 200);
}

function loadVisiblePaths(): void {
  window.clearTimeout(pathsTimer);
  renderPathsChip();
  renderPathsInfo();
  if (map.getZoom() < PATH_MIN_ZOOM) return;
  pathsTimer = window.setTimeout(() => {
    const b = map.getBounds();
    void paths.load(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()).then(pathsLoaded);
  }, 250);
}
map.on('moveend overlayadd overlayremove', loadVisiblePaths);

let warnedPaths = false;
function pathsUnavailable(): void {
  if (warnedPaths) return;
  warnedPaths = true;
  toast('Some footpaths couldn’t be downloaded (the free server is busy). Snapping still works.', 'info', 6000);
}

function routeBox(points: LatLng[]): [number, number, number, number] {
  const b = L.latLngBounds(points.map((p) => [p.lat, p.lon] as L.LatLngTuple)).pad(0.05);
  return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
}

function loadPathsAround(points: LatLng[]): void {
  if (points.length === 0) return;
  void paths.load(...routeBox(points), 30).then(pathsLoaded);
}

/** The area footpath info and "Update" refer to: the open route, else what's on screen. */
function footpathArea(): [number, number, number, number] | null {
  if (store.hasRoute) return routeBox(store.route.anchors);
  if (map.getZoom() < PATH_MIN_ZOOM) return null;
  const b = map.getBounds();
  return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
}

function renderPathsInfo(): void {
  const area = footpathArea();
  const oldest = area ? paths.oldestIn(...area) : null;
  $('paths-info').textContent =
    oldest === null
      ? 'Footpaths for this area aren’t downloaded yet.'
      : `Footpaths downloaded ${new Date(oldest).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`;
}

$('paths-refresh').addEventListener('click', async () => {
  const area = footpathArea();
  if (!area) {
    toast('Zoom in on the area you want to update first.');
    return;
  }
  const btn = $<HTMLButtonElement>('paths-refresh');
  btn.disabled = true;
  btn.textContent = 'Updating…';
  try {
    const n = await paths.refresh(...area);
    toast(`Footpaths updated (${n} area${n === 1 ? '' : 's'}).`);
  } catch (e) {
    toast(
      e instanceof Error && e.message.startsWith('Zoom')
        ? e.message
        : 'Couldn’t reach the footpath servers. Your saved footpaths are still shown; try again later.',
      'error',
      6000,
    );
  } finally {
    btn.disabled = false;
    btn.textContent = 'Update footpaths here';
  }
});

// ---------- public rights of way along the route ----------
const ON_PATH_M = 8;
const kindAt = (p: LatLng): RightOfWay | null =>
  (paths.nearest(p, ON_PATH_M, RIGHTS_OF_WAY)?.way.kind as RightOfWay | undefined) ?? null;

let coverageTimer: number | undefined;
function scheduleCoverage(): void {
  window.clearTimeout(coverageTimer);
  coverageTimer = window.setTimeout(() => {
    const r = store.route;
    const tiles = r.anchors.length > 1 ? paths.tilesLoadedIn(...routeBox(r.anchors)) : { loaded: 0, total: 0 };
    const cov = tiles.loaded > 0 ? routeCoverage(routeLine(r), kindAt) : null;
    routeLayer.renderCoverage(cov?.runs ?? []);
    panel.setCoverage(cov, tiles.loaded < tiles.total);
  }, 300);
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
  hoverElevation: (p) => routeLayer.showHover(p),
  retryElevation: () => scheduleElevation(0),
  showWaypoint: (id) => {
    const w = waypointsOf(store.route).find((x) => x.id === id);
    if (w) map.setView([w.lat, w.lon], Math.max(map.getZoom(), 16));
  },
});

// ---------- elevation ----------
const elevation = new ElevationService(kv<number>('elevation'));
let elevationTimer: number | undefined;
let elevationJob: AbortController | null = null;
/** Heights are fetched once the route settles (not while sections are still being snapped). */
function scheduleElevation(delay = 1200): void {
  window.clearTimeout(elevationTimer);
  const r = store.route;
  if (r.anchors.length < 2) {
    elevationJob?.abort();
    panel.setElevation(null);
    return;
  }
  if (r.segments.some((s) => s.status === 'pending')) return;
  elevationTimer = window.setTimeout(async () => {
    elevationJob?.abort();
    const job = (elevationJob = new AbortController());
    const shown = store.route;
    const slow = window.setTimeout(() => panel.setElevation({ loading: true }), 600);
    try {
      const profile = await elevation.profile(routeLine(shown), job.signal);
      if (job === elevationJob) panel.setElevation({ profile });
    } catch (e) {
      if (job === elevationJob && (e as Error).name !== 'AbortError') panel.setElevation({ error: (e as Error).message });
    } finally {
      window.clearTimeout(slow);
    }
  }, delay);
}

let saveTimer: number | undefined;
store.subscribe((reason) => {
  if (store.settings.units !== getUnits()) {
    setUnits(store.settings.units);
    renderScale();
    markers.render(routeLine(store.route), store.settings.units);
  }
  if (reason !== 'view') markers.render(routeLine(store.route), store.settings.units);
  const r = store.route;
  routeLayer.render(r, store.mode, store.range, store.selectedAnchor);
  routeLayer.renderWaypoints(waypointsOf(r));
  if (reason === 'load') {
    routeLayer.renderGhost(r.original);
    routeLayer.renderReference(store.reference?.points ?? null);
  }
  // An edit while optimising (or previewing) makes the suggestion out of date.
  const optRoute = optimising?.route ?? proposal?.route;
  if (optRoute && optRoute !== r) {
    clearOptimise();
    toast('Optimising stopped because the route changed.');
  }
  panel.render();
  renderChrome();
  renderOptimise();
  if (reason !== 'view') scheduleCoverage();
  if (reason !== 'view') snapper.sync();
  if (reason !== 'view') scheduleElevation(reason === 'load' ? 0 : 1200);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(persist, 600);
});

// ---------- my routes (library) ----------
const library = new Library(kv<RouteRecord>('routes'));
const folder = new GpxFolder(kv<unknown>('handles'));

/** Saves the open route: quickly to this tab's session, and into "My routes". */
function persist(): void {
  window.clearTimeout(saveTimer);
  store.saveSession();
  const rec = store.toRecord();
  if (rec) void library.save(rec).then(renderLibraryIfOpen, () => undefined);
}

const libraryPanel = setupLibraryPanel({
  store,
  library,
  folder,
  persist,
  openRecord,
  importFiles,
  drawNewRoute,
  exportOpen: () => exportRoute(false),
  closeOpen: () => {
    store.reference = null;
    store.load(emptyRoute());
    store.saveSession();
  },
});
function renderLibraryIfOpen(): void {
  libraryPanel.renderIfOpen();
}

function recordFromGpx(text: string, fileName: string, updatedAt = Date.now()): RouteRecord {
  const g = parseGpx(text, baseName(fileName));
  const route = { ...routeFromPoints(g.name, g.points), waypoints: importWaypoints(g.waypoints, g.points) };
  return { id: newRouteId(), name: g.name, route, reference: null, updatedAt, exportedAt: null, dirty: false, fileName };
}

/** Opens a route from "My routes" (saving the one that was open). */
function openRecord(rec: RouteRecord): void {
  persist();
  store.reference = rec.reference;
  store.load(rec.route, rec);
  const pts = rec.route.anchors.length ? rec.route.anchors : (rec.reference?.points ?? []);
  routeLayer.fitTo(pts);
  loadPathsAround(pts);
  persist();
}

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
  panel.measure();
  document.querySelectorAll<HTMLButtonElement>('#modebar button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === store.mode));
  });
  $('modebar').hidden = !has && store.mode !== 'draw';
  walking?.render();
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
    text.innerHTML = `<b>${b - a} section${b - a === 1 ? '' : 's'} selected</b> (${dist(len)}). Drag the yellow handle to move it.`;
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
  actions.push({ label: 'Add a waypoint here', run: () => void editWaypoint({ lat: r.anchors[i].lat, lon: r.anchors[i].lon }) });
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
  popup(at, `Section ${i + 1} · ${modeText}`, describe[seg.status] ?? mostlyOn(seg.geometry), actions);
}

function mostlyOn(geometry: LatLng[]): string | null {
  if (paths.all.length === 0) return null;
  const { metres, total } = routeCoverage(geometry, kindAt);
  if (total === 0) return null;
  const [kind, m] = (Object.entries(metres) as [keyof typeof metres, number][]).sort((a, b) => b[1] - a[1])[0];
  if (m / total < 0.5) return 'Partly on public rights of way.';
  return kind === 'none' ? 'Mostly not on a public right of way.' : `Mostly on: ${PATH_STYLE[kind].label}.`;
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

// ---------- my location & recording a walk ----------
const walking = setupWalking({
  store,
  map,
  drawAt,
  finishWalk(points, follow, continueRoute) {
    const walk = routeFromWalk(store.route.name, points, follow);
    if (continueRoute) {
      store.commit(joinRoutes(store.route, walk, follow));
    } else {
      persist();
      const day = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      store.reference = null;
      store.load({ ...walk, name: `Walk ${day}` });
    }
    if (follow) {
      // Show the walk itself in purple, to compare against and copy from.
      store.reference = { name: 'Your walk', points };
      routeLayer.renderReference(points);
      store.emit('view');
      loadPathsAround(points);
    }
    routeLayer.fitTo(store.route.anchors);
    toast(
      follow
        ? 'Putting your walk onto the mapped paths. Check anything flagged on the route card.'
        : 'Your walk is now a route. Export it when you’re ready.',
      'info',
      5000,
    );
    return true;
  },
});

// ---------- waypoints ----------
const wptDialog = $<HTMLDialogElement>('wpt-dialog');
$('wpt-types').append(
  ...(Object.entries(WAYPOINT_TYPES) as [WaypointType, (typeof WAYPOINT_TYPES)[WaypointType]][]).map(([t, v]) =>
    h('label', {}, h('input', { type: 'radio', name: 'wpt-type', value: t }), `${v.icon} ${v.label}`),
  ),
);

/** Opens the waypoint editor: for a new waypoint at a spot, or to change or delete an existing one. */
function editWaypoint(w: Waypoint | LatLng): Promise<void> {
  const existing = 'id' in w ? w : null;
  $('wpt-title').textContent = existing ? 'Waypoint' : 'Add a waypoint';
  $('wpt-delete').hidden = !existing;
  const name = $<HTMLInputElement>('wpt-name');
  name.value = existing?.name ?? '';
  const type = existing?.type ?? 'other';
  wptDialog.querySelectorAll<HTMLInputElement>('input[name=wpt-type]').forEach((r) => (r.checked = r.value === type));
  wptDialog.returnValue = '';
  wptDialog.showModal();
  name.focus();
  return new Promise((resolve) =>
    wptDialog.addEventListener(
      'close',
      () => {
        const picked = (wptDialog.querySelector<HTMLInputElement>('input[name=wpt-type]:checked')?.value ?? 'other') as WaypointType;
        const label = name.value.trim();
        if (wptDialog.returnValue === 'delete' && existing) store.commit(removeWaypoint(store.route, existing.id));
        else if (wptDialog.returnValue === 'save' && existing) store.commit(updateWaypoint(store.route, existing.id, { name: label, type: picked }));
        else if (wptDialog.returnValue === 'save') {
          store.commit(addWaypoint(store.route, { id: newWaypointId(), lat: w.lat, lon: w.lon, name: label, type: picked }));
        }
        resolve();
      },
      { once: true },
    ),
  );
}
// Pressing Enter in the name field saves.
$('wpt-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    wptDialog.close('save');
  }
});

// Right-click (or long-press on a phone) on the map.
map.on('contextmenu', (e: L.LeafletMouseEvent) => {
  if (!store.hasRoute) return;
  popup(e.latlng, 'Here', null, [{ label: 'Add a waypoint here', run: () => void editWaypoint({ lat: e.latlng.lat, lon: e.latlng.lng }) }]);
});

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
    const rec = recordFromGpx(await readFile(file), file.name);
    openRecord(rec);
    const route = rec.route;
    const dense = route.segments.some((s) => s.mode === 'recording');
    toast(
      dense
        ? `Opened “${rec.name}”. It’s a detailed track, so it’s been kept as recorded.`
        : `Opened “${rec.name}” with ${route.anchors.length} points. Press “Snap all to paths” to fix it.`,
      'info',
      5000,
    );
  } catch (e) {
    toast(e instanceof GpxError ? e.message : 'Couldn’t open that file.', 'error', 5000);
  }
}

/** Several files go into "My routes"; the first one is opened. One file is just opened. */
async function importFiles(files: File[]): Promise<void> {
  if (files.length === 1) return openRouteFile(files[0]);
  const now = Date.now();
  const added: RouteRecord[] = [];
  const failed: string[] = [];
  for (const [i, f] of files.entries()) {
    try {
      const rec = recordFromGpx(await readFile(f), f.name, now - i); // keeps the files' order in the list
      await library.save(rec);
      added.push(rec);
    } catch {
      failed.push(f.name);
    }
  }
  if (added.length) openRecord(added[0]);
  toast(
    `Added ${added.length} route${added.length === 1 ? '' : 's'} to My routes.${failed.length ? ` Couldn’t read: ${failed.join(', ')}.` : ''}`,
    failed.length ? 'error' : 'info',
    6000,
  );
  renderLibraryIfOpen();
}

async function openRecordingFile(file: File): Promise<void> {
  try {
    const g = parseGpx(await readFile(file), baseName(file.name));
    store.reference = { name: g.name, points: g.points };
    routeLayer.renderReference(g.points);
    if (!map.hasLayer(routeLayer.reference)) routeLayer.reference.addTo(map);
    if (!store.hasRoute) routeLayer.fitTo(g.points);
    store.emit('view');
    toast(`Showing your recording “${g.name}” in purple. Select a section to copy it from the recording.`, 'info', 5000);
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
  const files = [...(openInput.files ?? [])];
  if (files.length) void importFiles(files);
  openInput.value = '';
});
recInput.addEventListener('change', () => {
  const f = recInput.files?.[0];
  if (f) void openRecordingFile(f);
  recInput.value = '';
});
$('empty-draw').addEventListener('click', drawNewRoute);
function drawNewRoute(): void {
  persist();
  store.reference = null;
  store.load(emptyRoute('New route'));
  store.setMode('draw');
  loadVisiblePaths();
  toast('Zoom to where the walk starts, then tap the map to place points.');
}

// ---------- export ----------
const exportMenu = $('export-menu');
function setExportMenu(open: boolean): void {
  exportMenu.hidden = !open;
  $('export-btn').setAttribute('aria-expanded', String(open));
  if (!open) return;
  const b = $('export-btn').getBoundingClientRect();
  exportMenu.style.top = `${b.bottom + 6}px`;
  exportMenu.style.left = `${Math.max(8, Math.min(b.left, window.innerWidth - exportMenu.offsetWidth - 8))}px`;
  $('export-folder').hidden = !folder.ready || !folder.name;
  $('export-folder-title').textContent = `Save in “${folder.name}”`;
  const n = store.route.anchors.length;
  $('export-route-note').textContent = `Also adds your ${n} points as a route, for apps that rebuild a route from its points.`;
  exportMenu.querySelector<HTMLButtonElement>('button')?.focus();
}
$('export-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  setExportMenu(!!exportMenu.hidden);
});
document.addEventListener('click', (e) => {
  if (!exportMenu.hidden && !exportMenu.contains(e.target as Node)) setExportMenu(false);
});
exportMenu.addEventListener('click', (e) => {
  const kind = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-export]')?.dataset.export;
  if (!kind) return;
  setExportMenu(false);
  void exportRoute(kind === 'route', kind === 'folder');
});

async function exportRoute(withRoutePoints: boolean, toFolder = false): Promise<void> {
  const r = store.route;
  const pending = r.segments.filter((s) => s.status === 'pending').length;
  const toCheck = r.segments.filter((s) => s.status === 'flagged').length;
  if (pending && !confirm(`${pending} section(s) are still being snapped. Export anyway?`)) return;
  if (toCheck && !confirm(`${toCheck} section(s) still need checking. Export anyway?`)) return;
  const waypoints = gpxWaypoints(r);
  const extras = withRoutePoints ? { routePoints: r.anchors, waypoints } : { waypoints };
  if (toFolder) {
    try {
      await folder.write(fixedFileName(r.name), gpxText(r.name, routeLine(r), extras));
      toast(`Saved “${fixedFileName(r.name)}” in your “${folder.name}” folder.`);
    } catch {
      toast('Couldn’t save into the folder. Reconnect it from My routes, or export to downloads.', 'error', 6000);
      return;
    }
  } else {
    const res = await exportGpx(r.name, routeLine(r), extras);
    if (res === 'cancelled') return;
    toast(res === 'shared' ? 'Exported.' : `Exported “${fixedFileName(r.name)}” to your downloads.`);
  }
  store.dirty = false;
  store.exportedAt = Date.now();
  persist();
}

// ---------- optimise points ----------
let optimising: { ctl: AbortController; route: Route; checks: number } | null = null;
let proposal: { route: Route; result: OptimizeResult } | null = null;

function optimiseReadiness(): { ok: boolean; note: string } {
  const segs = store.route.segments;
  if (segs.some((s) => s.status === 'pending')) return { ok: false, note: 'Wait for snapping to finish.' };
  if (segs.some((s) => s.status === 'flagged' || s.status === 'failed'))
    return { ok: false, note: 'Check the flagged sections first.' };
  if (optimizableRuns(store.route).length === 0)
    return {
      ok: false,
      note: segs.some((s) => s.mode === 'straight')
        ? 'Snap the route to paths first.'
        : 'Works on sections that follow paths.',
    };
  return { ok: true, note: 'Finds the fewest points that keep this exact route. The route line doesn’t change.' };
}

function renderOptimise(): void {
  const ready = optimiseReadiness();
  const btn = $<HTMLButtonElement>('optimise-btn');
  btn.disabled = !ready.ok || !!optimising || !!proposal;
  $('optimise-note').textContent = ready.note;
  const bar = $('optbar');
  bar.hidden = !optimising && !proposal;
  if (bar.hidden) return;
  const apply = $<HTMLButtonElement>('opt-apply');
  const text = $('opt-text');
  if (optimising) {
    text.textContent = `Checking your route against the paths… ${optimising.checks} check${optimising.checks === 1 ? '' : 's'}`;
    apply.hidden = true;
    $('opt-cancel').textContent = 'Cancel';
    return;
  }
  const { before, after, unchecked } = proposal!.result;
  const skipped = unchecked
    ? ` ${unchecked} stretch${unchecked === 1 ? '' : 'es'} couldn’t be checked, so ${unchecked === 1 ? 'it keeps its' : 'they keep their'} original points.`
    : '';
  if (after >= before) {
    text.textContent = `Your points are already about as few as this route needs.${skipped}`;
    apply.hidden = true;
    $('opt-cancel').textContent = 'Close';
  } else {
    text.replaceChildren(h('b', { textContent: `${before} → ${after} points` }), ` · route line unchanged.${skipped}`);
    apply.hidden = false;
    $('opt-cancel').textContent = 'Cancel';
  }
}

function clearOptimise(): void {
  optimising?.ctl.abort();
  optimising = null;
  proposal = null;
  routeLayer.renderProposal(null);
  renderOptimise();
}

async function startOptimise(): Promise<void> {
  const route = store.route;
  const profile = store.settings.profile;
  const job = { ctl: new AbortController(), route, checks: 0 };
  optimising = job;
  renderOptimise();
  try {
    const result = await optimizePoints(route, (a, b) => router.route(a, b, profile), {
      signal: job.ctl.signal,
      onProgress: (n) => {
        job.checks = n;
        if (optimising === job) renderOptimise();
      },
    });
    if (optimising !== job) return;
    optimising = null;
    proposal = { route, result };
    const removed = new Set<number>();
    const points: LatLng[] = [];
    for (const run of result.runs) {
      for (let i = run.from + 1; i < run.to; i++) removed.add(i);
      points.push(...run.cuts.map((k) => run.line[k]));
    }
    routeLayer.renderProposal(points, removed);
  } catch (e) {
    if (optimising !== job) return; // cancelled
    optimising = null;
    toast(e instanceof Error ? `Couldn’t optimise: ${e.message}` : 'Couldn’t optimise the points.', 'error');
  }
  renderOptimise();
}

$('optimise-btn').addEventListener('click', () => void startOptimise());
$('opt-cancel').addEventListener('click', clearOptimise);
$('opt-apply').addEventListener('click', () => {
  if (!proposal) return;
  const { route, result } = proposal;
  clearOptimise();
  if (store.route !== route) return;
  store.commit(applyOptimized(route, result.runs));
  toast(`Now ${result.after} points. The route line hasn’t changed.`);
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
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length) return;
  // A dropped file becomes the recording when a route is already open and the user holds Shift.
  if (e.shiftKey && store.hasRoute) void openRecordingFile(files[0]);
  else void importFiles(files);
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
  $<HTMLSelectElement>('set-units').value = store.settings.units;
  void renderSavedPaths();
  dlg.showModal();
});
async function renderSavedPaths(): Promise<void> {
  const st = await paths.cacheStats().catch(() => ({ tiles: 0, oldest: null }));
  $('paths-saved').textContent = st.tiles
    ? `${st.tiles} area${st.tiles === 1 ? '' : 's'} saved on this device.`
    : 'No footpaths saved on this device yet.';
  $<HTMLButtonElement>('paths-clear').disabled = st.tiles === 0;
}
$('paths-clear').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!confirm('Delete all saved footpath data? It will download again when needed.')) return;
  await paths.clearCache();
  await renderSavedPaths();
  toast('Saved footpaths cleared.');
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
    units: $<HTMLSelectElement>('set-units').value as 'mi' | 'km',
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
    setExportMenu(false);
    if (optimising || proposal) clearOptimise();
    if (store.mode !== 'edit') store.setMode('edit');
  }
});

// Everything is kept in My routes, so closing the tab loses nothing.
window.addEventListener('beforeunload', persist);
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && persist());

// ---------- start ----------
if (store.restoreSession()) {
  routeLayer.fitTo(store.route.anchors);
  loadPathsAround(store.route.anchors);
  persist(); // (a route saved before My routes existed joins it here)
  toast(`Carried on from where you left off: “${store.route.name}”.`);
} else {
  store.emit('load');
}
void folder.restore();

// Test hook for automated checks (harmless in production).
(window as unknown as { __gpxFixer: unknown }).__gpxFixer = { store, map, paths };
