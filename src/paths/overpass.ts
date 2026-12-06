import { bounds, nearestPointOnLine, type LatLng } from '../geo/geometry';
import { MemoryTileCache, type CacheStats, type TileCache } from './tileCache';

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

/** Saved tiles older than this are shown at once but quietly re-downloaded. */
export const STALE_MS = 60 * 24 * 60 * 60 * 1000;

export interface PathStoreOptions {
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
  cache?: TileCache;
  now?: () => number;
}

export interface LoadResult {
  /** Ways in the requested tiles (the overlay skips ones it has already drawn). */
  ways: PathWay[];
  /** Tiles that could not be loaded from the cache or any server. */
  failed: number;
}

type Box = { s: number; w: number; n: number; e: number };

/** The footpath network, downloaded in tiles, saved on the device, refreshable on demand. */
export class PathStore {
  /** Called when ways change outside a load() call (background or manual refresh). */
  onUpdate: (() => void) | null = null;
  /** Called as soon as each tile's ways are available (saved copy or download), so they can be drawn. */
  onTile: ((ways: PathWay[]) => void) | null = null;
  /** Called with the number of tiles still downloading. */
  onProgress: ((downloading: number) => void) | null = null;

  private tileWays = new Map<string, PathWay[]>();
  private tileAge = new Map<string, number>();
  private inflight = new Map<string, Promise<void>>();
  private ways = new Map<number, PathWay>();
  private boxes = new Map<number, Box>();
  private queue: Promise<unknown> = Promise.resolve();
  private downloading = 0;
  private next = 0;
  private readonly fetchFn: typeof fetch;
  private readonly retryDelayMs: number;
  private readonly cache: TileCache;
  private readonly now: () => number;

  constructor(opts: PathStoreOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((...a) => fetch(...a));
    this.retryDelayMs = opts.retryDelayMs ?? 1500;
    this.cache = opts.cache ?? new MemoryTileCache();
    this.now = opts.now ?? Date.now;
  }

  get all(): PathWay[] {
    return [...this.ways.values()];
  }

  /** Makes sure every tile covering the box is loaded (saved copy first, else download). */
  async load(s: number, w: number, n: number, e: number, maxTiles = 12): Promise<LoadResult> {
    const tiles = tilesFor(s, w, n, e);
    if (tiles.length > maxTiles) return { ways: [], failed: 0 };
    const results = await Promise.allSettled(tiles.map(([y, x]) => this.ensureTile(y, x)));
    const ways: PathWay[] = [];
    for (const [y, x] of tiles) ways.push(...(this.tileWays.get(tileKey(y, x)) ?? []));
    return { ways, failed: results.filter((r) => r.status === 'rejected').length };
  }

  /** Re-downloads every tile covering the box, ignoring saved copies. Resolves with tiles updated. */
  async refresh(s: number, w: number, n: number, e: number, maxTiles = 30): Promise<number> {
    const tiles = tilesFor(s, w, n, e);
    if (tiles.length > maxTiles) throw new Error('Zoom in further to update footpaths.');
    const results = await Promise.allSettled(tiles.map(([y, x]) => this.download(y, x)));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    if (ok === 0) throw (results[0] as PromiseRejectedResult).reason;
    this.rebuild();
    this.onUpdate?.();
    return ok;
  }

  /** Forgets every saved tile (what's on screen stays until the page is reloaded). */
  async clearCache(): Promise<void> {
    await this.cache.clear();
  }

  cacheStats(): Promise<CacheStats> {
    return this.cache.stats();
  }

  /** How many of the tiles covering the box are loaded. */
  tilesLoadedIn(s: number, w: number, n: number, e: number): { loaded: number; total: number } {
    const tiles = tilesFor(s, w, n, e);
    return { loaded: tiles.filter(([y, x]) => this.tileWays.has(tileKey(y, x))).length, total: tiles.length };
  }

  /** When the oldest loaded tile in the box was downloaded, or null if none are loaded. */
  oldestIn(s: number, w: number, n: number, e: number): number | null {
    let oldest: number | null = null;
    for (const [y, x] of tilesFor(s, w, n, e)) {
      const t = this.tileAge.get(tileKey(y, x));
      if (t !== undefined) oldest = oldest === null ? t : Math.min(oldest, t);
    }
    return oldest;
  }

  private ensureTile(y: number, x: number): Promise<void> {
    const key = tileKey(y, x);
    if (this.tileWays.has(key)) return Promise.resolve();
    let p = this.inflight.get(key);
    if (!p) {
      p = (async () => {
        const saved = await this.cache.get(key).catch(() => undefined);
        if (saved) {
          this.setTile(key, saved.ways, saved.fetchedAt);
          if (this.now() - saved.fetchedAt > STALE_MS) {
            this.download(y, x)
              .then(() => {
                this.rebuild();
                this.onUpdate?.();
              })
              .catch(() => {
                /* keep showing the saved copy */
              });
          }
          return;
        }
        await this.download(y, x);
      })().finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  /** Downloads one tile (queued: one request at a time), stores it in memory and the cache. */
  private download(y: number, x: number): Promise<void> {
    const key = tileKey(y, x);
    const s = y * TILE_DEG;
    const w = x * TILE_DEG;
    this.downloading++;
    this.onProgress?.(this.downloading);
    // One request at a time: the public Overpass servers rate-limit parallel requests.
    const p = this.queue.then(() => this.fetchTile(s, w, s + TILE_DEG, w + TILE_DEG));
    this.queue = p.then(
      () => undefined,
      () => undefined,
    );
    return p
      .then((ways) => {
        const fetchedAt = this.now();
        this.setTile(key, ways, fetchedAt);
        this.cache.put(key, { ways, fetchedAt }).catch(() => {
          /* storage full or blocked: still works for this visit */
        });
      })
      .finally(() => {
        this.downloading--;
        this.onProgress?.(this.downloading);
      });
  }

  private setTile(key: string, ways: PathWay[], fetchedAt: number): void {
    this.tileWays.set(key, ways);
    this.tileAge.set(key, fetchedAt);
    for (const way of ways) {
      if (!this.ways.has(way.id)) {
        this.ways.set(way.id, way);
        this.boxes.set(way.id, bounds(way.coords)!);
      }
    }
    this.onTile?.(ways);
  }

  /** Rebuilds the way index from the loaded tiles (after a refresh replaced some). */
  private rebuild(): void {
    this.ways.clear();
    this.boxes.clear();
    for (const list of this.tileWays.values()) {
      for (const way of list) {
        this.ways.set(way.id, way);
        this.boxes.set(way.id, bounds(way.coords)!);
      }
    }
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

  /** Nearest point on any known way within maxDistM (optionally only certain kinds), or null. */
  nearest(
    p: LatLng,
    maxDistM: number,
    kinds?: ReadonlySet<PathKind>,
  ): { point: LatLng; way: PathWay; dist: number } | null {
    const dLat = maxDistM / 111000;
    const dLon = dLat / Math.cos((p.lat * Math.PI) / 180);
    let best: { point: LatLng; way: PathWay; dist: number } | null = null;
    for (const way of this.ways.values()) {
      if (kinds && !kinds.has(way.kind)) continue;
      const b = this.boxes.get(way.id)!;
      if (p.lat < b.s - dLat || p.lat > b.n + dLat || p.lon < b.w - dLon || p.lon > b.e + dLon) continue;
      const r = nearestPointOnLine(p, way.coords);
      if (r.dist <= maxDistM && (!best || r.dist < best.dist)) best = { point: r.point, way, dist: r.dist };
    }
    return best;
  }
}

function tileKey(y: number, x: number): string {
  return `${y},${x}`;
}
