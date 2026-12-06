import {
  haversine,
  junctionSpurLength,
  lineLength,
  nearestPointOnLine,
  samePoint,
  simplifyIndices,
  type LatLng,
} from '../geo/geometry';
import type { Waypoint } from './waypoints';

/**
 * straight  – a straight line between the two anchors (what old hand-plotted GPX files are made of)
 * snapped   – routed along real paths by the router
 * recording – geometry copied from a GPS recording / dense imported track
 */
export type SegmentMode = 'straight' | 'snapped' | 'recording';

/**
 * ok       – settled
 * pending  – waiting to be (re)snapped
 * flagged  – snapped, but differs a lot from the original: needs your review
 * failed   – the router could not snap it
 */
export type SegmentStatus = 'ok' | 'pending' | 'flagged' | 'failed';

export interface Segment {
  mode: SegmentMode;
  /** Full geometry for this section. For straight/pending segments this is just the two anchors. */
  geometry: LatLng[];
  status: SegmentStatus;
  /** Why it is flagged / failed, shown to the user. */
  note?: string;
}

export interface Route {
  name: string;
  anchors: LatLng[];
  /** segments[i] joins anchors[i] → anchors[i + 1] */
  segments: Segment[];
  /** The line as originally imported, drawn as a faint "ghost" for comparison. */
  original: LatLng[];
  /** Named places along the way (car park, pub…). Missing in routes saved before waypoints existed. */
  waypoints?: Waypoint[];
}

/** Hand-plotted routes have widely spaced points; recordings are dense. */
export const SPARSE_SPACING_M = 50;
export const RECORDING_SIMPLIFY_M = 15;
export const MAX_SPUR_M = 60;
export const LOOP_CLOSE_M = 100;

export function straightSegment(a: LatLng, b: LatLng): Segment {
  return { mode: 'straight', geometry: [a, b], status: 'ok' };
}

export function pendingSnap(a: LatLng, b: LatLng): Segment {
  return { mode: 'snapped', geometry: [a, b], status: 'pending' };
}

/** New segment between a and b, snapped (pending) or straight. */
export function freshSegment(a: LatLng, b: LatLng, snap: boolean): Segment {
  return snap ? pendingSnap(a, b) : straightSegment(a, b);
}

function keepsSnap(seg: Segment | undefined): boolean {
  return seg?.mode === 'snapped';
}

export function emptyRoute(name = 'New route'): Route {
  return { name, anchors: [], segments: [], original: [] };
}

export function averageSpacing(points: readonly LatLng[]): number {
  return points.length < 2 ? 0 : lineLength(points) / (points.length - 1);
}

/**
 * Build a route from imported points.
 * Sparse (hand-plotted) → every point is an anchor joined by straight segments.
 * Dense (recorded)      → simplified anchors, segments keep the recorded geometry.
 */
export function routeFromPoints(name: string, points: readonly LatLng[], opts: { dense?: boolean } = {}): Route {
  const pts = points.map((p) => ({ ...p }));
  if (pts.length < 2 || (!opts.dense && averageSpacing(pts) > SPARSE_SPACING_M)) {
    return {
      name,
      anchors: pts,
      segments: pts.slice(1).map((p, i) => straightSegment(pts[i], p)),
      original: pts,
    };
  }
  const idx = simplifyIndices(pts, RECORDING_SIMPLIFY_M);
  const anchors = idx.map((i) => pts[i]);
  const segments: Segment[] = [];
  for (let k = 1; k < idx.length; k++) {
    segments.push({ mode: 'recording', geometry: pts.slice(idx[k - 1], idx[k] + 1), status: 'ok' });
  }
  return { name, anchors, segments, original: pts };
}

/** Anchors for a walk that will be snapped to paths: only its bends, so few routing requests. */
export const WALK_SKETCH_M = 30;

/**
 * A route from a walk recorded in the app.
 * follow = false: kept exactly as walked.
 * follow = true:  a point at each bend, joined by sections waiting to be snapped to the paths.
 */
export function routeFromWalk(name: string, points: readonly LatLng[], follow: boolean): Route {
  const pts = points.map(({ lat, lon }) => ({ lat, lon }));
  if (!follow) return routeFromPoints(name, pts, { dense: true });
  const anchors = simplifyIndices(pts, WALK_SKETCH_M).map((i) => pts[i]);
  return { name, anchors, segments: anchors.slice(1).map((p, i) => pendingSnap(anchors[i], p)), original: pts };
}

/** Carries route a on with route b, joining a's finish to b's start. */
export function joinRoutes(a: Route, b: Route, snap: boolean): Route {
  if (a.anchors.length === 0) return { ...b, name: a.name || b.name };
  if (b.anchors.length === 0) return a;
  const end = a.anchors[a.anchors.length - 1];
  const start = b.anchors[0];
  const join = haversine(end, start) < 1 ? straightSegment(end, start) : freshSegment(end, start, snap);
  return {
    ...a,
    anchors: [...a.anchors, ...b.anchors],
    segments: [...a.segments, join, ...b.segments],
    original: a.original.length ? a.original : a.anchors,
  };
}

/** The whole route as one line (what gets exported). */
export function routeLine(r: Route): LatLng[] {
  if (r.anchors.length === 1) return [r.anchors[0]];
  const out: LatLng[] = [];
  for (const seg of r.segments) {
    for (const p of seg.geometry) {
      if (out.length === 0 || !samePoint(out[out.length - 1], p, 0.05)) out.push(p);
    }
  }
  return out;
}

export function routeLength(r: Route): number {
  return lineLength(routeLine(r));
}

export function isLoop(r: Route): boolean {
  return r.anchors.length >= 3 && haversine(r.anchors[0], r.anchors[r.anchors.length - 1]) <= LOOP_CLOSE_M;
}

function withSegments(r: Route, anchors: LatLng[], segments: Segment[]): Route {
  return { ...r, anchors, segments };
}

// ---------- point operations ----------

export function moveAnchor(r: Route, i: number, p: LatLng): Route {
  const anchors = r.anchors.slice();
  anchors[i] = p;
  const segments = r.segments.slice();
  if (i > 0) segments[i - 1] = freshSegment(anchors[i - 1], p, keepsSnap(r.segments[i - 1]));
  if (i < segments.length) segments[i] = freshSegment(p, anchors[i + 1], keepsSnap(r.segments[i]));
  return withSegments(r, anchors, segments);
}

/**
 * Splits segment segIdx at the point on it nearest to p, without changing the route's shape.
 * Returns the new route and the new anchor's index.
 */
export function insertAnchor(r: Route, segIdx: number, p: LatLng): { route: Route; index: number } {
  const seg = r.segments[segIdx];
  const proj = nearestPointOnLine(p, seg.geometry);
  const at = proj.point;
  const first: Segment = { ...seg, geometry: [...seg.geometry.slice(0, proj.index + 1), at] };
  const second: Segment = { ...seg, geometry: [at, ...seg.geometry.slice(proj.index + 1)] };
  if (seg.mode === 'straight') {
    first.geometry = [r.anchors[segIdx], at];
    second.geometry = [at, r.anchors[segIdx + 1]];
  }
  const anchors = r.anchors.slice();
  anchors.splice(segIdx + 1, 0, at);
  const segments = r.segments.slice();
  segments.splice(segIdx, 1, first, second);
  return { route: withSegments(r, anchors, segments), index: segIdx + 1 };
}

export function deleteAnchor(r: Route, i: number): Route {
  const n = r.anchors.length;
  if (n <= 1) return withSegments(r, [], []);
  const anchors = r.anchors.slice();
  const segments = r.segments.slice();
  if (i === 0) {
    anchors.shift();
    segments.shift();
  } else if (i === n - 1) {
    anchors.pop();
    segments.pop();
  } else {
    const snap = keepsSnap(r.segments[i - 1]) || keepsSnap(r.segments[i]);
    anchors.splice(i, 1);
    segments.splice(i - 1, 2, freshSegment(anchors[i - 1], anchors[i], snap));
  }
  return withSegments(r, anchors, segments);
}

export function appendAnchor(r: Route, p: LatLng, snap: boolean): Route {
  const anchors = [...r.anchors, p];
  const segments = r.anchors.length
    ? [...r.segments, freshSegment(r.anchors[r.anchors.length - 1], p, snap)]
    : [];
  return withSegments(r, anchors, segments);
}

// ---------- segment operations ----------

export function replaceSegment(r: Route, i: number, seg: Segment): Route {
  const segments = r.segments.slice();
  segments[i] = seg;
  return withSegments(r, r.anchors, segments);
}

export function setSegmentMode(r: Route, i: number, mode: 'straight' | 'snapped'): Route {
  return replaceSegment(r, i, freshSegment(r.anchors[i], r.anchors[i + 1], mode === 'snapped'));
}

export function acceptSegment(r: Route, i: number): Route {
  const seg = r.segments[i];
  return replaceSegment(r, i, { ...seg, status: 'ok', note: undefined });
}

/** Marks every straight segment for snapping (leaves recorded/snapped ones alone). */
export function snapAll(r: Route): Route {
  const segments = r.segments.map((s, i) =>
    s.mode === 'straight' || s.status === 'failed' ? pendingSnap(r.anchors[i], r.anchors[i + 1]) : s,
  );
  return withSegments(r, r.anchors, segments);
}

// ---------- range operations (a < b are anchor indices) ----------

function norm(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

/** Cuts out everything between anchors a and b and joins them directly. */
export function deleteRange(r: Route, a0: number, b0: number, snap: boolean): Route {
  const [a, b] = norm(a0, b0);
  if (b - a < 1) return r;
  const anchors = [...r.anchors.slice(0, a + 1), ...r.anchors.slice(b)];
  const segments = [
    ...r.segments.slice(0, a),
    freshSegment(r.anchors[a], r.anchors[b], snap),
    ...r.segments.slice(b),
  ];
  return withSegments(r, anchors, segments);
}

export function straightenRange(r: Route, a0: number, b0: number): Route {
  const [a, b] = norm(a0, b0);
  const segments = r.segments.map((s, i) => (i >= a && i < b ? straightSegment(r.anchors[i], r.anchors[i + 1]) : s));
  return withSegments(r, r.anchors, segments);
}

export function snapRange(r: Route, a0: number, b0: number): Route {
  const [a, b] = norm(a0, b0);
  const segments = r.segments.map((s, i) => (i >= a && i < b ? pendingSnap(r.anchors[i], r.anchors[i + 1]) : s));
  return withSegments(r, r.anchors, segments);
}

/** Moves anchors a..b (and the sections between them) by a lat/lon offset. */
export function translateRange(r: Route, a0: number, b0: number, dLat: number, dLon: number): Route {
  const [a, b] = norm(a0, b0);
  const shift = (p: LatLng): LatLng => ({ ...p, lat: p.lat + dLat, lon: p.lon + dLon });
  const anchors = r.anchors.map((p, i) => (i >= a && i <= b ? shift(p) : p));
  const segments = r.segments.map((s, i) => {
    if (i >= a && i < b) return { ...s, geometry: s.geometry.map(shift) };
    if (i === a - 1 || i === b) return freshSegment(anchors[i], anchors[i + 1], keepsSnap(s));
    return s;
  });
  return withSegments(r, anchors, segments);
}

/**
 * Replaces the route between anchors a and b with the matching stretch of a recorded trace.
 * Returns null if the trace doesn't pass near both anchors.
 */
export function replaceRangeWithTrace(
  r: Route,
  a0: number,
  b0: number,
  trace: readonly LatLng[],
  maxGapM = 100,
): Route | null {
  const [a, b] = norm(a0, b0);
  if (b - a < 1 || trace.length < 2) return null;
  const pa = nearestPointOnLine(r.anchors[a], trace);
  const pb = nearestPointOnLine(r.anchors[b], trace);
  if (pa.dist > maxGapM || pb.dist > maxGapM) return null;
  let slice: LatLng[];
  if (pa.index < pb.index || (pa.index === pb.index && pa.t <= pb.t)) {
    slice = [pa.point, ...trace.slice(pa.index + 1, pb.index + 1), pb.point];
  } else {
    slice = [pa.point, ...trace.slice(pb.index + 1, pa.index + 1).reverse(), pb.point];
  }
  const geometry = [r.anchors[a], ...slice, r.anchors[b]].filter(
    (p, i, arr) => i === 0 || !samePoint(arr[i - 1], p, 0.05),
  );
  const anchors = [...r.anchors.slice(0, a + 1), ...r.anchors.slice(b)];
  const segments = [
    ...r.segments.slice(0, a),
    { mode: 'recording', geometry, status: 'ok' } as Segment,
    ...r.segments.slice(b),
  ];
  return withSegments(r, anchors, segments);
}

// ---------- whole-route operations ----------

export function reverseRoute(r: Route): Route {
  return withSegments(
    r,
    r.anchors.slice().reverse(),
    r.segments
      .slice()
      .reverse()
      .map((s) => ({ ...s, geometry: s.geometry.slice().reverse() })),
  );
}

/** For circular walks: start (and finish) at anchor i instead. */
export function setStart(r: Route, i: number): Route {
  if (!isLoop(r)) return r;
  // Close any small gap between finish and start first, so rotating doesn't leave a jump.
  const first = r.anchors[0];
  const last = r.anchors[r.anchors.length - 1];
  const closed = samePoint(first, last, 0.5)
    ? r
    : withSegments(r, [...r.anchors, first], [...r.segments, freshSegment(last, first, keepsSnap(r.segments.at(-1)))]);
  const n = closed.anchors.length;
  if (i <= 0 || i >= n - 1) return r;
  const anchors = [...closed.anchors.slice(i, n), ...closed.anchors.slice(1, i + 1)];
  const segments = [...closed.segments.slice(i), ...closed.segments.slice(0, i)];
  return withSegments(r, anchors, segments);
}

/**
 * Removes the little out-and-back "spurs" a router adds when an anchor sits just beside the
 * path: segment i walks out to the anchor's nearest path point and segment i+1 walks straight back.
 */
export function trimSpurs(r: Route, maxSpurM = MAX_SPUR_M): Route {
  let changed = false;
  const segments = r.segments.slice();
  for (let i = 0; i < segments.length - 1; i++) {
    const s1 = segments[i];
    const s2 = segments[i + 1];
    if (s1.mode !== 'snapped' || s2.mode !== 'snapped' || s1.status === 'pending' || s2.status === 'pending') continue;
    const k = junctionSpurLength(s1.geometry, s2.geometry, maxSpurM);
    if (k > 0) {
      segments[i] = { ...s1, geometry: s1.geometry.slice(0, s1.geometry.length - k) };
      segments[i + 1] = { ...s2, geometry: s2.geometry.slice(k) };
      changed = true;
    }
  }
  return changed ? withSegments(r, r.anchors, segments) : r;
}

/** Segments that still need routing. */
export function pendingSegments(r: Route): number[] {
  const out: number[] = [];
  r.segments.forEach((s, i) => s.status === 'pending' && out.push(i));
  return out;
}

// ---------- optimised points ----------

/** A run of snapped sections re-cut at new points (see routing/optimize.ts). */
export interface OptimizedRun {
  /** Anchor indices: the run replaces segments from … to-1 and the anchors between. */
  from: number;
  to: number;
  /** The run's line as it appears in the route. */
  line: LatLng[];
  /** Indices into `line` where the new points go, in order, not including the ends. */
  cuts: number[];
}

/**
 * Replaces the points inside each run with points on the line at `cuts`. Each new section is a
 * slice of the existing line, so the route line is exactly the same afterwards.
 */
export function applyOptimized(r: Route, runs: readonly OptimizedRun[]): Route {
  const anchors = r.anchors.slice();
  const segments = r.segments.slice();
  for (const run of [...runs].sort((a, b) => b.from - a.from)) {
    const idx = [0, ...run.cuts, run.line.length - 1];
    const newSegments: Segment[] = idx
      .slice(1)
      .map((end, k) => ({ mode: 'snapped', status: 'ok', geometry: run.line.slice(idx[k], end + 1) }));
    anchors.splice(run.from + 1, run.to - run.from - 1, ...run.cuts.map((k) => run.line[k]));
    segments.splice(run.from, run.to - run.from, ...newSegments);
  }
  return withSegments(r, anchors, segments);
}
