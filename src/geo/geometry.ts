export interface LatLng {
  lat: number;
  lon: number;
  ele?: number;
}

const R = 6371008.8; // mean Earth radius, metres
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function lineLength(pts: readonly LatLng[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
  return d;
}

export function samePoint(a: LatLng, b: LatLng, toleranceM = 0.5): boolean {
  return haversine(a, b) <= toleranceM;
}

/** Local flat projection (metres) around a reference latitude. Fine at walking scales. */
function toXY(p: LatLng, ref: LatLng): [number, number] {
  return [(p.lon - ref.lon) * Math.cos(ref.lat * RAD) * R * RAD, (p.lat - ref.lat) * R * RAD];
}

function fromXY(x: number, y: number, ref: LatLng): LatLng {
  return { lat: ref.lat + y / (R * RAD), lon: ref.lon + x / (Math.cos(ref.lat * RAD) * R * RAD) };
}

export interface SegmentProjection {
  point: LatLng;
  /** 0..1 along a→b */
  t: number;
  dist: number;
}

export function nearestPointOnSegment(p: LatLng, a: LatLng, b: LatLng): SegmentProjection {
  const [ax, ay] = toXY(a, p);
  const [bx, by] = toXY(b, p);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { point: fromXY(x, y, p), t, dist: Math.hypot(x, y) };
}

export interface LineProjection extends SegmentProjection {
  /** index of the line segment (between index and index+1) */
  index: number;
}

export function nearestPointOnLine(p: LatLng, line: readonly LatLng[]): LineProjection {
  if (line.length === 0) throw new Error('empty line');
  if (line.length === 1) return { point: line[0], t: 0, dist: haversine(p, line[0]), index: 0 };
  let best: LineProjection | null = null;
  for (let i = 0; i < line.length - 1; i++) {
    const r = nearestPointOnSegment(p, line[i], line[i + 1]);
    if (!best || r.dist < best.dist) best = { ...r, index: i };
  }
  return best!;
}

export function distanceToLine(p: LatLng, line: readonly LatLng[]): number {
  return nearestPointOnLine(p, line).dist;
}

/** Douglas-Peucker. Returns indices of kept points (always includes first and last). */
export function simplifyIndices(pts: readonly LatLng[], toleranceM: number): number[] {
  if (pts.length <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = nearestPointOnSegment(pts[i], pts[s], pts[e]).dist;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx !== -1 && maxD > toleranceM) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out: number[] = [];
  keep.forEach((k, i) => k && out.push(i));
  return out;
}

export function simplify(pts: readonly LatLng[], toleranceM: number): LatLng[] {
  return simplifyIndices(pts, toleranceM).map((i) => pts[i]);
}

/** Adds interpolated points so no gap is longer than stepM. */
export function densify(pts: readonly LatLng[], stepM: number): LatLng[] {
  if (pts.length < 2) return [...pts];
  const out: LatLng[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.floor(haversine(a, b) / stepM);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
    }
    out.push(b);
  }
  return out;
}

/** Symmetric Hausdorff distance between two polylines (vertex-to-line, after densifying). */
export function hausdorff(a: readonly LatLng[], b: readonly LatLng[], stepM = 10): number {
  const da = densify(a, stepM);
  const db = densify(b, stepM);
  let max = 0;
  for (const p of da) max = Math.max(max, distanceToLine(p, b));
  for (const p of db) max = Math.max(max, distanceToLine(p, a));
  return max;
}

/** Mean distance from points along `line` (every stepM) to `ref`. Used as a "how well does it match" score. */
export function meanDistance(line: readonly LatLng[], ref: readonly LatLng[], stepM = 10): number {
  if (line.length === 0 || ref.length === 0) return NaN;
  const pts = densify(line, stepM);
  let sum = 0;
  for (const p of pts) sum += distanceToLine(p, ref);
  return sum / pts.length;
}

/**
 * Where routed segment `a` ends by walking out to a point and segment `b` starts by walking
 * straight back again (a "spur" to reach an anchor that is beside the path), returns how many
 * vertices to trim from each side. Returns 0 if there is no short spur.
 */
export function junctionSpurLength(
  a: readonly LatLng[],
  b: readonly LatLng[],
  maxSpurM: number,
  toleranceM = 1.5,
): number {
  let k = 0;
  while (
    k + 1 < a.length - 1 &&
    k + 1 < b.length - 1 &&
    samePoint(a[a.length - 2 - k], b[k + 1], toleranceM)
  ) {
    k++;
  }
  if (k === 0) return 0;
  const spur = lineLength(a.slice(a.length - 1 - k));
  return spur <= maxSpurM ? k : 0;
}

export function bounds(pts: readonly LatLng[]): { s: number; w: number; n: number; e: number } | null {
  if (pts.length === 0) return null;
  let s = Infinity,
    w = Infinity,
    n = -Infinity,
    e = -Infinity;
  for (const p of pts) {
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
    w = Math.min(w, p.lon);
    e = Math.max(e, p.lon);
  }
  return { s, w, n, e };
}

/** Compass bearing from a to b, in degrees (0 = north, 90 = east). */
export function bearing(a: LatLng, b: LatLng): number {
  const RADI = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * RADI) * Math.cos(b.lat * RADI);
  const x =
    Math.cos(a.lat * RADI) * Math.sin(b.lat * RADI) -
    Math.sin(a.lat * RADI) * Math.cos(b.lat * RADI) * Math.cos((b.lon - a.lon) * RADI);
  return ((Math.atan2(y, x) / RADI) + 360) % 360;
}

export interface PointAlong {
  point: LatLng;
  /** Distance from the start (m). */
  d: number;
  /** Direction of travel there (degrees). */
  bearing: number;
}

/** Points at first, first + every, first + 2·every … along the line (not past its end). */
export function pointsAlong(line: readonly LatLng[], every: number, first = every): PointAlong[] {
  const out: PointAlong[] = [];
  let walked = 0;
  let next = first;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const len = haversine(a, b);
    while (len > 0 && next <= walked + len) {
      const t = (next - walked) / len;
      out.push({ point: { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t }, d: next, bearing: bearing(a, b) });
      next += every;
    }
    walked += len;
  }
  return out;
}
