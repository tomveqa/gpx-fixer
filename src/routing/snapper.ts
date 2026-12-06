import { samePoint, type LatLng } from '../geo/geometry';
import { pendingSegments, trimSpurs, type Route, type Segment } from '../model/route';
import type { Router } from './brouter';
import { reviewSnap } from './review';

/**
 * Applies a routed line to every pending segment between a and b in the route (matched by anchor
 * positions, so results that arrive after an undo/redo still land in the right place).
 */
export function applySnapResult(
  r: Route,
  a: LatLng,
  b: LatLng,
  result: { line: LatLng[] } | { error: string },
): Route {
  let changed = false;
  const segments = r.segments.map((s, i): Segment => {
    if (s.status !== 'pending' || !samePoint(r.anchors[i], a, 0.05) || !samePoint(r.anchors[i + 1], b, 0.05)) return s;
    changed = true;
    if ('error' in result) {
      return { mode: 'snapped', geometry: [a, b], status: 'failed', note: result.error };
    }
    const review = reviewSnap(a, b, result.line);
    return {
      mode: 'snapped',
      geometry: result.line,
      status: review.flagged ? 'flagged' : 'ok',
      note: review.note,
    };
  });
  return changed ? trimSpurs({ ...r, segments }) : r;
}

/**
 * Watches the route for pending segments and routes them in the background.
 * `get` returns the current route; `set` stores an updated one without adding an undo step.
 */
export class Snapper {
  private inFlight = new Set<string>();

  constructor(
    private readonly router: Router,
    private readonly get: () => Route,
    private readonly set: (r: Route) => void,
    private readonly profile: () => string,
  ) {}

  get busy(): number {
    return this.inFlight.size;
  }

  /** Call after every route change. */
  sync(): void {
    const r = this.get();
    for (const i of pendingSegments(r)) {
      const a = r.anchors[i];
      const b = r.anchors[i + 1];
      const profile = this.profile();
      const k = `${profile}|${a.lat},${a.lon}|${b.lat},${b.lon}`;
      if (this.inFlight.has(k)) continue;
      this.inFlight.add(k);
      this.router
        .route(a, b, profile)
        .then(
          (line) => ({ line }),
          (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }),
        )
        .then((result) => {
          this.inFlight.delete(k);
          const next = applySnapResult(this.get(), a, b, result);
          if (next !== this.get()) this.set(next);
          else this.set(this.get()); // still notify so "busy" indicators update
        });
    }
  }
}
