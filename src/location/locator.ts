import { haversine, type LatLng } from '../geo/geometry';

export interface Fix extends LatLng {
  /** Metres (95% confidence radius, as reported by the device). */
  accuracy: number;
  time: number;
}

/** Fixes less accurate than this are shown on the map but not recorded. */
export const MAX_ACCURACY_M = 35;
/** Standing still: don't record jitter. */
export const MIN_MOVE_M = 5;

/** Should this fix be added to a recorded walk? */
export function keepFix(last: Fix | null, f: Fix): boolean {
  if (!Number.isFinite(f.accuracy) || f.accuracy > MAX_ACCURACY_M) return false;
  return !last || haversine(last, f) >= MIN_MOVE_M;
}

export type LocatorProblem = 'denied' | 'unavailable' | 'unsupported';

/** Watches the device's position while anyone is listening. */
export class Locator {
  last: Fix | null = null;
  private watchId: number | null = null;
  private listeners = new Set<(f: Fix) => void>();

  constructor(
    private readonly onProblem: (p: LocatorProblem) => void,
    private readonly geo: Geolocation | undefined = typeof navigator !== 'undefined' ? navigator.geolocation : undefined,
  ) {}

  get active(): boolean {
    return this.watchId !== null;
  }

  listen(fn: (f: Fix) => void): () => void {
    this.listeners.add(fn);
    this.ensure();
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stop();
    };
  }

  private ensure(): void {
    if (this.active) return;
    if (!this.geo) {
      this.onProblem('unsupported');
      return;
    }
    this.watchId = this.geo.watchPosition(
      (pos) => {
        const f: Fix = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          time: pos.timestamp,
        };
        this.last = f;
        for (const fn of this.listeners) fn(f);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          this.stop();
          this.onProblem('denied');
        } else {
          this.onProblem('unavailable'); // keeps watching: it often recovers
        }
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
    );
  }

  private stop(): void {
    if (this.watchId !== null) this.geo?.clearWatch(this.watchId);
    this.watchId = null;
    this.last = null;
  }
}
