import L from 'leaflet';
import type { LatLng } from '../geo/geometry';
import type { Route, Segment } from '../model/route';
import type { Mode, RangeSelection } from '../app/store';
import type { CoverageRun } from '../paths/coverage';
import { EDGE_PANE, PATH_STYLE, ROUTE_PANE } from './layers';
import { WAYPOINT_TYPES, type Waypoint } from '../model/waypoints';

export interface RouteLayerHandlers {
  onAnchorDragEnd(i: number, p: LatLng, free: boolean): void;
  onAnchorClick(i: number, at: L.LatLng): void;
  onAnchorDelete(i: number): void;
  onSegmentClick(i: number, at: L.LatLng): void;
  onRangeMove(dLat: number, dLon: number): void;
  onWaypointClick(id: string): void;
  onWaypointMove(id: string, p: LatLng): void;
}

export const COLORS = {
  route: '#c2187a',
  flagged: '#e8590c', // deep orange, dashed: clearly not the yellow right-of-way edging
  failed: '#d7263d',
  recording: '#0f8b8d',
  ghost: '#4b5a52',
  reference: '#7b4bd6', // the GPS recording
  range: '#1d2a22',
};

const ll = (p: LatLng): L.LatLngTuple => [p.lat, p.lon];
const toLatLng = (p: L.LatLng): LatLng => ({ lat: p.lat, lon: p.lng });

export function segmentStyle(seg: Segment): L.PolylineOptions {
  if (seg.status === 'pending') return { color: COLORS.route, weight: 4, opacity: 0.5, dashArray: '6 8' };
  if (seg.status === 'failed') return { color: COLORS.failed, weight: 4, opacity: 0.95, dashArray: '3 7' };
  if (seg.status === 'flagged') return { color: COLORS.flagged, weight: 5, opacity: 1, dashArray: '10 6' };
  if (seg.mode === 'straight') return { color: COLORS.route, weight: 3, opacity: 0.9, dashArray: '2 7' };
  if (seg.mode === 'recording') return { color: COLORS.recording, weight: 5, opacity: 0.9 };
  return { color: COLORS.route, weight: 5, opacity: 0.9 };
}

const TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/** The marker is a larger transparent grab area (bigger on touch screens) around a small waymark disc. */
function anchorIcon(kind: string, label = ''): L.DivIcon {
  const grab = TOUCH ? 34 : 20;
  return L.divIcon({
    className: `anchor ${kind}`,
    html: `<i>${label}</i>`,
    iconSize: [grab, grab],
  });
}

export class RouteLayer {
  readonly ghost = L.layerGroup();
  readonly reference = L.layerGroup();
  private lines = L.layerGroup();
  private anchors = L.layerGroup();
  private rangeLayer = L.layerGroup();
  private segLines: L.Polyline[] = [];
  private markers: L.Marker[] = [];
  /** "Optimise points" preview: the suggested points, and the current ones that would go. */
  private proposal = L.layerGroup();
  private removed = new Set<number>();
  /**
   * Canvas, not SVG: Chromium sometimes fails to repaint a resized Leaflet SVG layer, leaving
   * parts of the route invisible. A canvas is fully redrawn on every update.
   */
  private renderer = L.canvas({ padding: 0.5, tolerance: 4, pane: ROUTE_PANE });
  /** Right-of-way edging, drawn under the route line (own canvas so it doesn't redraw with every edit). */
  private edgeRenderer = L.canvas({ padding: 0.5, pane: EDGE_PANE });
  private edging = L.layerGroup();

  constructor(
    private readonly map: L.Map,
    private readonly h: RouteLayerHandlers,
  ) {
    this.edging.addTo(map);
    this.lines.addTo(map);
    // Shrink / hide in-between points when zoomed out so the route stays readable.
    const zoomClass = () => {
      const z = map.getZoom();
      map.getContainer().classList.toggle('zoom-mid', z < 15 && z >= 13);
      map.getContainer().classList.toggle('zoom-far', z < 13);
    };
    map.on('zoomend', zoomClass);
    zoomClass();
    this.rangeLayer.addTo(map);
    this.anchors.addTo(map);
    this.proposal.addTo(map);
  }

  /** Wide soft bands in waymark colours wherever the route is on a public right of way. */
  renderCoverage(runs: CoverageRun[]): void {
    this.edging.clearLayers();
    for (const run of runs) {
      if (!run.kind || run.points.length < 2) continue;
      L.polyline(run.points.map(ll), {
        renderer: this.edgeRenderer,
        pane: EDGE_PANE,
        color: PATH_STYLE[run.kind].color,
        weight: 13,
        opacity: 0.75,
        lineCap: 'butt',
        interactive: false,
      }).addTo(this.edging);
    }
  }

  renderGhost(original: LatLng[]): void {
    this.ghost.clearLayers();
    if (original.length < 2) return;
    L.polyline(original.map(ll), {
      color: COLORS.ghost,
      weight: 2,
      opacity: 0.55,
      dashArray: '1 5',
      interactive: false,
      renderer: this.renderer,
    }).addTo(this.ghost);
  }

  renderReference(points: LatLng[] | null): void {
    this.reference.clearLayers();
    if (!points || points.length < 2) return;
    L.polyline(points.map(ll), { color: COLORS.reference, weight: 3, opacity: 0.75, interactive: false, renderer: this.renderer }).addTo(
      this.reference,
    );
  }

  render(r: Route, mode: Mode, range: RangeSelection | null, selected: number | null): void {
    this.lines.clearLayers();
    this.anchors.clearLayers();
    this.rangeLayer.clearLayers();
    this.segLines = [];
    this.markers = [];

    // Range highlight goes underneath the route.
    if (range && range.b !== null) {
      const [a, b] = range.a < range.b ? [range.a, range.b] : [range.b, range.a];
      for (let i = a; i < b; i++) {
        L.polyline(r.segments[i].geometry.map(ll), {
          color: COLORS.range,
          weight: 13,
          opacity: 0.22,
          lineCap: 'round',
          interactive: false,
          renderer: this.renderer,
        }).addTo(this.rangeLayer);
      }
    }

    r.segments.forEach((seg, i) => {
      const pts = seg.geometry.map(ll);
      const line = L.polyline(pts, { ...segmentStyle(seg), interactive: false, renderer: this.renderer });
      line.addTo(this.lines);
      this.segLines.push(line);
      // Fat invisible line on top makes the route easy to click/tap.
      const hit = L.polyline(pts, { weight: 18, opacity: 0, renderer: this.renderer });
      hit.on('click', (e) => {
        L.DomEvent.stop(e);
        this.h.onSegmentClick(i, e.latlng);
      });
      hit.addTo(this.lines);
    });

    const n = r.anchors.length;
    const loop = n > 2 && r.anchors[0].lat === r.anchors[n - 1].lat && r.anchors[0].lon === r.anchors[n - 1].lon;
    r.anchors.forEach((p, i) => {
      const inRange =
        range && (range.b === null ? i === range.a : i >= Math.min(range.a, range.b) && i <= Math.max(range.a, range.b));
      let kind = 'via';
      let label = '';
      if (i === 0) {
        kind = 'terminus start';
        label = 'S';
      } else if (i === n - 1) {
        kind = 'terminus finish';
        label = loop ? 'S' : 'F';
      }
      if (inRange) kind += ' in-range';
      if (selected === i) kind += ' selected';
      if (this.removed.has(i)) kind += ' removed';
      const m = L.marker(ll(p), {
        icon: anchorIcon(kind, label),
        draggable: mode !== 'range',
        autoPan: true,
        keyboard: false,
        zIndexOffset: i === 0 ? 1000 : 0,
      });
      m.on('drag', () => this.previewDrag(r, i, m.getLatLng()));
      m.on('dragend', (e) => {
        const free = !!(e as unknown as { originalEvent?: MouseEvent }).originalEvent?.altKey || altHeld;
        this.h.onAnchorDragEnd(i, toLatLng(m.getLatLng()), free);
      });
      m.on('click', (e) => {
        L.DomEvent.stop(e);
        this.h.onAnchorClick(i, m.getLatLng());
      });
      m.on('contextmenu', (e) => {
        L.DomEvent.stop(e);
        this.h.onAnchorDelete(i);
      });
      m.addTo(this.anchors);
      this.markers.push(m);
    });

    if (range && range.b !== null && mode === 'range') this.addMoveHandle(r, range);
  }

  /** While dragging a point, show its neighbouring sections as straight lines. */
  private previewDrag(r: Route, i: number, at: L.LatLng): void {
    const prev = this.segLines[i - 1];
    const next = this.segLines[i];
    if (prev) prev.setLatLngs([ll(r.anchors[i - 1]), at]);
    if (next) next.setLatLngs([at, ll(r.anchors[i + 1])]);
  }

  private addMoveHandle(r: Route, range: RangeSelection): void {
    const [a, b] = range.a < range.b! ? [range.a, range.b!] : [range.b!, range.a];
    const mid = Math.floor((a + b) / 2);
    const segMid = r.segments[mid]?.geometry;
    const at = segMid ? segMid[Math.floor(segMid.length / 2)] : r.anchors[mid];
    const start = L.latLng(at.lat, at.lon);
    const handle = L.marker(start, {
      draggable: true,
      icon: L.divIcon({ className: 'move-handle', html: '<span>✥</span>', iconSize: [34, 34] }),
      title: 'Drag to move this section',
      zIndexOffset: 2000,
    });
    // Live preview: shift a copy of the section's line as the handle moves.
    const preview = L.polyline(
      r.segments.slice(a, b).flatMap((s) => s.geometry.map(ll)),
      { color: COLORS.range, weight: 3, dashArray: '4 6', interactive: false, renderer: this.renderer },
    );
    const original = preview.getLatLngs() as L.LatLng[];
    handle.on('dragstart', () => preview.addTo(this.rangeLayer));
    handle.on('drag', () => {
      const p = handle.getLatLng();
      const dLat = p.lat - start.lat;
      const dLon = p.lng - start.lng;
      preview.setLatLngs(original.map((q) => [q.lat + dLat, q.lng + dLon] as L.LatLngTuple));
    });
    handle.on('dragend', () => {
      const p = handle.getLatLng();
      this.h.onRangeMove(p.lat - start.lat, p.lng - start.lng);
    });
    handle.addTo(this.rangeLayer);
  }

  /** Shows suggested points as diamonds and fades the points they replace. Pass null to clear. */
  renderProposal(points: LatLng[] | null, removed: Set<number> = new Set()): void {
    this.proposal.clearLayers();
    this.removed = points ? removed : new Set();
    this.markers.forEach((m, i) => m.getElement()?.classList.toggle('removed', this.removed.has(i)));
    for (const p of points ?? []) {
      L.marker(ll(p), {
        icon: L.divIcon({ className: 'proposed', html: '<i></i>', iconSize: [20, 20] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 1500,
      }).addTo(this.proposal);
    }
  }

  private waypoints = L.layerGroup();

  /** Named waypoints as pins: drag to move, tap to rename or delete. */
  renderWaypoints(list: readonly Waypoint[]): void {
    if (!this.map.hasLayer(this.waypoints)) this.waypoints.addTo(this.map);
    this.waypoints.clearLayers();
    for (const w of list) {
      const m = L.marker(ll(w), {
        icon: L.divIcon({
          className: `wpt wpt-${w.type}`,
          html: `<span aria-hidden="true"><b>${WAYPOINT_TYPES[w.type].icon}</b></span>`,
          iconSize: [30, 36],
          iconAnchor: [15, 35],
        }),
        draggable: true,
        title: w.name || WAYPOINT_TYPES[w.type].label,
        zIndexOffset: 1200,
      });
      m.on('click', (e) => {
        L.DomEvent.stop(e);
        this.h.onWaypointClick(w.id);
      });
      m.on('contextmenu', (e) => L.DomEvent.stop(e));
      m.on('dragend', () => this.h.onWaypointMove(w.id, toLatLng(m.getLatLng())));
      m.addTo(this.waypoints);
    }
  }

  private hover: L.Marker | null = null;

  /** Marks the spot being read on the elevation chart. */
  showHover(p: LatLng | null): void {
    if (!p) {
      this.hover?.remove();
      this.hover = null;
      return;
    }
    if (!this.hover) {
      this.hover = L.marker(ll(p), {
        icon: L.divIcon({ className: 'elev-here', html: '<i></i>', iconSize: [18, 18] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 2500,
      }).addTo(this.map);
    }
    this.hover.setLatLng(ll(p));
  }

  fitTo(points: LatLng[]): void {
    if (points.length === 0) return;
    // Keep the route clear of the route card (left on desktop, bottom sheet on phones).
    const card = document.getElementById('card');
    const phone = window.matchMedia('(max-width: 760px)').matches;
    const cardW = card && !card.hidden && !phone ? card.offsetWidth + 12 : 0;
    const cardH = card && !card.hidden && phone ? card.offsetHeight : 0;
    this.map.fitBounds(L.latLngBounds(points.map(ll)), {
      paddingTopLeft: [cardW + 30, 30],
      paddingBottomRight: [30, cardH + 80],
    });
  }
}

// Track the Alt key so touch-less "free drag" also works when the drag event lacks modifier info.
let altHeld = false;
window.addEventListener('keydown', (e) => e.key === 'Alt' && (altHeld = true));
window.addEventListener('keyup', (e) => e.key === 'Alt' && (altHeld = false));
window.addEventListener('blur', () => (altHeld = false));
