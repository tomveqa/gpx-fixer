import { haversine, type LatLng } from '../geo/geometry';
import type { KV } from '../storage/db';

/** Free elevation service (Copernicus 90 m terrain data), no key needed. */
export const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
/** A height every this many metres along the route. */
export const SAMPLE_M = 25;
const PER_REQUEST = 100;
/** Rises smaller than this are terrain-data noise, not climbing. */
const CLIMB_NOISE_M = 3;

export class ElevationError extends Error {}

export interface Profile {
  /** Distance along the route of each sample (m). */
  d: number[];
  /** Height above sea level of each sample (m). */
  ele: number[];
  points: LatLng[];
  ascent: number;
  descent: number;
  min: number;
  max: number;
}

/** Points every `step` metres along the line, with their distance from the start. */
export function samplePoints(line: readonly LatLng[], step = SAMPLE_M): { points: LatLng[]; d: number[] } {
  if (line.length === 0) return { points: [], d: [] };
  const points: LatLng[] = [line[0]];
  const d = [0];
  let walked = 0;
  let next = step;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const len = haversine(a, b);
    while (len > 0 && next <= walked + len) {
      const t = (next - walked) / len;
      points.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
      d.push(next);
      next += step;
    }
    walked += len;
  }
  if (walked - d[d.length - 1] > 1) {
    points.push(line[line.length - 1]);
    d.push(walked);
  }
  return { points, d };
}

/** Total climb and descent, ignoring wobbles smaller than `noise`. */
export function climb(ele: readonly number[], noise = CLIMB_NOISE_M): { ascent: number; descent: number } {
  let ascent = 0;
  let descent = 0;
  if (ele.length === 0) return { ascent, descent };
  let ref = ele[0];
  for (const h of ele) {
    if (h - ref >= noise) (ascent += h - ref), (ref = h);
    else if (ref - h >= noise) (descent += ref - h), (ref = h);
  }
  return { ascent, descent };
}

/** Naismith's rule: 5 km/h, plus 10 minutes for every 100 m of climbing. Minutes. */
export function naismith(distanceM: number, ascentM: number): number {
  return (distanceM / 5000) * 60 + (ascentM / 100) * 10;
}

/** "≈ 2 h 10 min", rounded to 5 minutes. */
export function walkingTime(minutes: number): string {
  const m = Math.max(5, Math.round(minutes / 5) * 5);
  const h = Math.floor(m / 60);
  return `≈ ${h ? `${h} h ` : ''}${m % 60 || !h ? `${m % 60} min` : ''}`.trim();
}

/** ~11 m grid: nearby samples share a height and a cache entry. */
const key = (p: LatLng) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;

export class ElevationService {
  private memory = new Map<string, number>();

  constructor(
    private readonly cache: KV<number>,
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
    private readonly url = ELEVATION_URL,
  ) {}

  async profile(line: readonly LatLng[], signal?: AbortSignal): Promise<Profile> {
    const { points, d } = samplePoints(line);
    const keys = points.map(key);
    const want = [...new Set(keys.filter((k) => !this.memory.has(k)))];
    if (want.length) {
      const saved = await this.cache.getMany(want).catch(() => want.map(() => undefined));
      want.forEach((k, i) => saved[i] !== undefined && this.memory.set(k, saved[i]!));
    }
    const missing = [...new Set(keys.filter((k) => !this.memory.has(k)))];
    for (let i = 0; i < missing.length; i += PER_REQUEST) {
      const batch = missing.slice(i, i + PER_REQUEST);
      const lat = batch.map((k) => k.split(',')[0]).join(',');
      const lon = batch.map((k) => k.split(',')[1]).join(',');
      let heights: unknown;
      try {
        const res = await this.fetchFn(`${this.url}?latitude=${lat}&longitude=${lon}`, { signal });
        if (!res.ok) throw new ElevationError(`Elevation server error ${res.status}`);
        heights = ((await res.json()) as { elevation?: unknown }).elevation;
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        throw e instanceof ElevationError ? e : new ElevationError('Couldn’t reach the elevation server.');
      }
      if (!Array.isArray(heights) || heights.length !== batch.length) throw new ElevationError('The elevation server gave an odd answer.');
      const entries = batch.map((k, j) => [k, Number(heights[j])] as [string, number]).filter(([, h]) => Number.isFinite(h));
      for (const [k, h] of entries) this.memory.set(k, h);
      void this.cache.putMany(entries).catch(() => undefined);
    }
    const ele = keys.map((k) => this.memory.get(k) ?? NaN);
    // Fill any gaps from neighbours so one missing height doesn't break the chart.
    for (let i = 0; i < ele.length; i++) if (!Number.isFinite(ele[i])) ele[i] = ele[i - 1] ?? ele.find(Number.isFinite) ?? 0;
    const { ascent, descent } = climb(ele);
    return { d, ele, points, ascent, descent, min: Math.min(...ele), max: Math.max(...ele) };
  }
}
