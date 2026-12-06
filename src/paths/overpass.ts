import { bounds, nearestPointOnLine, type LatLng } from '../geo/geometry';

/** How a way is drawn on the footpath overlay. `road` is used for snapping only. */
export type PathKind = 'footpath' | 'bridleway' | 'byway' | 'path' | 'track' | 'road';

export interface PathWay {
  id: number;
  kind: PathKind;
  name?: string;
  coords: LatLng[];
}

/** Public Overpass servers; they are often busy, so we rotate through them. */
export const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const TIMEOUT_MS = 30_000;

/** Paths are fetched in fixed grid tiles so panning reuses earlier downloads. */
export const TILE_DEG = 0.04;

export function classify(tags: Record<string, string>): PathKind {
  const d = tags.designation ?? '';
  const h = tags.highway ?? '';
  if (d === 'public_footpath') return 'footpath';
  if (d === 'public_bridleway' || h === 'bridleway') return 'bridleway';
  if (d === 'restricted_byway' || d.startsWith('byway')) return 'byway';
  if (h === 'track') return 'track';
  if (['footway', 'path', 'steps', 'pedestrian', 'cycleway'].includes(h)) return 'path';
  return 'road';
}

export function buildQuery(s: number, w: number, n: number, e: number): string {
  const bbox = `${s},${w},${n},${e}`;
  return `[out:json][timeout:25];
(
  way["highway"~"^(footway|path|track|bridleway|steps|cycleway|pedestrian|unclassified|residential|service|tertiary|living_street)$"](${bbox});
  way["designation"~"^(public_footpath|public_bridleway|restricted_byway|byway_open_to_all_traffic)$"](${bbox});
);
out tags geom;`;
}

interface OverpassJson {
  elements?: { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }[];
}

export function parseOverpass(json: unknown): PathWay[] {
  return ((json as OverpassJson).elements ?? [])
    .filter((el) => el.type === 'way' && el.geometry && el.geometry.length >= 2)
    .map((el) => ({
      id: el.id,
      kind: classify(el.tags ?? {}),
      name: el.tags?.name,
      coords: el.geometry!.map((g) => ({ lat: g.lat, lon: g.lon })),
    }));
}

export function tilesFor(s: number, w: number, n: number, e: number): [number, number][] {
  const out: [number, number][] = [];
  for (let y = Math.floor(s / TILE_DEG); y <= Math.floor(n / TILE_DEG); y++) {
    for (let x = Math.floor(w / TILE_DEG); x <= Math.floor(e / TILE_DEG); x++) out.push([y, x]);
  }
  return out;
}

/** Downloads and caches the path network tile by tile. */
export class PathStore {
  private tiles = new Map<string, Promise<PathWay[]>>();
  private ways = new Map<number, PathWay>();
  private queue: Promise<unknown> = Promise.resolve();
  private next = 0;
  private boxes = new Map<number, { s: number; w: number; n: number; e: number }>();

  constructor(
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
    private readonly retryDelayMs = 1500,
  ) {}

  get all(): PathWay[] {
    return [...this.ways.values()];
  }

  /** Loads all tiles covering the box. Resolves with the ways newly added. Skips huge areas. */
  async load(s: number, w: number, n: number, e: number, maxTiles = 12): Promise<PathWay[]> {
    const tiles = tilesFor(s, w, n, e);
    if (tiles.length > maxTiles) return [];
    const results = await Promise.all(tiles.map(([y, x]) => this.loadTile(y, x)));
    const added: PathWay[] = [];
    for (const list of results) {
      for (const way of list) {
        if (!this.ways.has(way.id)) {
          this.ways.set(way.id, way);
          this.boxes.set(way.id, bounds(way.coords)!);
          added.push(way);
        }
      }
    }
    return added;
  }

  private loadTile(y: number, x: number): Promise<PathWay[]> {
    const k = `${y},${x}`;
    let p = this.tiles.get(k);
    if (!p) {
      const s = y * TILE_DEG;
      const w = x * TILE_DEG;
      // One request at a time: the public Overpass servers rate-limit parallel requests.
      p = this.queue.then(() => this.fetchTile(s, w, s + TILE_DEG, w + TILE_DEG));
      this.queue = p.then(
        () => undefined,
        () => undefined,
      );
      this.tiles.set(k, p);
      p.catch(() => this.tiles.delete(k));
    }
    return p;
  }

  private async fetchTile(s: number, w: number, n: number, e: number): Promise<PathWay[]> {
    const body = 'data=' + encodeURIComponent(buildQuery(s, w, n, e));
    let lastErr: unknown;
    for (let attempt = 0; attempt < OVERPASS_URLS.length; attempt++) {
      const url = OVERPASS_URLS[(this.next + attempt) % OVERPASS_URLS.length];
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          body,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`Overpass ${res.status}`);
        // Broken servers sometimes answer 200 with an HTML error page, or JSON with a "remark".
        const json = JSON.parse(await res.text()) as { remark?: string };
        if (json.remark && /error/i.test(json.remark)) throw new Error(json.remark);
        this.next = (this.next + attempt) % OVERPASS_URLS.length; // stick with a server that works
        return parseOverpass(json);
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
      }
    }
    throw lastErr;
  }

  /** Nearest point on any known path/road within maxDistM, or null. */
  nearest(p: LatLng, maxDistM: number): { point: LatLng; way: PathWay; dist: number } | null {
    const dLat = maxDistM / 111000;
    const dLon = dLat / Math.cos((p.lat * Math.PI) / 180);
    let best: { point: LatLng; way: PathWay; dist: number } | null = null;
    for (const way of this.ways.values()) {
      const b = this.boxes.get(way.id)!;
      if (p.lat < b.s - dLat || p.lat > b.n + dLat || p.lon < b.w - dLon || p.lon > b.e + dLon) continue;
      const r = nearestPointOnLine(p, way.coords);
      if (r.dist <= maxDistM && (!best || r.dist < best.dist)) best = { point: r.point, way, dist: r.dist };
    }
    return best;
  }
}
