import type { LatLng } from '../geo/geometry';

export class RoutingError extends Error {}

export const BROUTER_URL = 'https://brouter.de/brouter';
export const DEFAULT_PROFILE = 'hiking-mountain';

export const PROFILES: { id: string; label: string }[] = [
  { id: 'hiking-mountain', label: 'Walking (prefers footpaths)' },
  { id: 'shortest', label: 'Shortest (any way)' },
  { id: 'trekking', label: 'Cycling / bridleways' },
];

type Fetch = typeof fetch;

/** Parses BRouter GeoJSON into points. Exported for tests. */
export function parseBrouterGeojson(json: unknown): LatLng[] {
  const coords = (json as { features?: { geometry?: { coordinates?: number[][] } }[] })?.features?.[0]?.geometry
    ?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) throw new RoutingError('Router returned no line');
  return coords.map(([lon, lat, ele]) => (Number.isFinite(ele) ? { lat, lon, ele } : { lat, lon }));
}

const key = (a: LatLng, b: LatLng, profile: string) =>
  `${profile}|${a.lat.toFixed(6)},${a.lon.toFixed(6)}|${b.lat.toFixed(6)},${b.lon.toFixed(6)}`;

/**
 * Routes between two points on the BRouter public server. Results are cached and requests are
 * queued (a couple at a time) so we stay polite to the free service.
 */
export class Router {
  private cache = new Map<string, Promise<LatLng[]>>();
  private queue: (() => void)[] = [];
  private active = 0;

  constructor(
    private readonly fetchFn: Fetch = (...args) => fetch(...args),
    /** One at a time with a short gap: the free public server blocks bursts. */
    private readonly concurrency = 1,
    private readonly gapMs = 120,
    private readonly busyBackoffMs = [3000, 8000],
    private readonly baseUrl = BROUTER_URL,
  ) {}

  route(a: LatLng, b: LatLng, profile = DEFAULT_PROFILE): Promise<LatLng[]> {
    const k = key(a, b, profile);
    let p = this.cache.get(k);
    if (!p) {
      p = this.enqueue(() => this.request(a, b, profile));
      this.cache.set(k, p);
      // Don't cache failures: allow retry.
      p.catch(() => this.cache.delete(k));
    }
    return p;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++;
        job()
          .then(resolve, reject)
          .finally(() =>
            setTimeout(() => {
              this.active--;
              this.queue.shift()?.();
            }, this.gapMs),
          );
      };
      if (this.active < this.concurrency) run();
      else this.queue.push(run);
    });
  }

  private async request(a: LatLng, b: LatLng, profile: string): Promise<LatLng[]> {
    const lonlats = `${a.lon.toFixed(6)},${a.lat.toFixed(6)}|${b.lon.toFixed(6)},${b.lat.toFixed(6)}`;
    const url = `${this.baseUrl}?lonlats=${lonlats}&profile=${encodeURIComponent(profile)}&alternativeidx=0&format=geojson`;
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.busyBackoffMs.length; attempt++) {
      let busy = false;
      try {
        const res = await this.fetchFn(url);
        const text = await res.text();
        if (res.ok) return parseBrouterGeojson(JSON.parse(text));
        // 403/429/503: the server is limiting requests. Wait and try again.
        busy = [403, 429, 502, 503, 504].includes(res.status);
        throw busy
          ? new RoutingError('The routing server is busy. Try again in a minute.')
          : new RoutingError(text.trim().slice(0, 200) || `Router error ${res.status}`);
      } catch (e) {
        lastErr = e;
        // A routing error (e.g. "target island detected") won't fix itself.
        if (e instanceof RoutingError && !busy) break;
        const wait = this.busyBackoffMs[attempt];
        if (wait === undefined) break;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw lastErr instanceof RoutingError ? lastErr : new RoutingError('Could not reach the routing server.');
  }
}
