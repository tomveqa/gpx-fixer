import { distanceToLine, hausdorff, lineLength, samePoint, type LatLng } from '../geo/geometry';
import type { OptimizedRun, Route } from '../model/route';

/**
 * "Optimise points": finds the fewest points that still make a router reproduce the route.
 *
 * Works on runs of settled, snapped sections. Straight and recorded sections can't be rebuilt by a
 * router, so their points are left alone. New points are always existing vertices of the route
 * line, so applying the result never changes the line itself.
 */

export type RouteFn = (a: LatLng, b: LatLng) => Promise<LatLng[]>;

/** A routed line "matches" the route if it never strays more than this… */
export const MATCH_M = 10;
/** …and its length is within max(MATCH_LEN_M, MATCH_LEN_FRAC × length). */
export const MATCH_LEN_M = 15;
export const MATCH_LEN_FRAC = 0.03;
/** New points are never placed closer than this to each other. */
export const MIN_GAP_M = 25;
/** How many times one stretch may be split before falling back to the original points. */
export const MAX_DEPTH = 7;
/** Requests to the free routing server per optimisation. */
export const MAX_CHECKS = 150;
/** Give up (keeping original points) after this many routing errors in a row: the server is down or busy. */
const MAX_ERRORS_IN_A_ROW = 3;

export interface Run {
  /** Anchor indices: the run covers segments from … to-1. */
  from: number;
  to: number;
  /** The run's line, exactly as it appears in the exported route. */
  line: LatLng[];
  /** Where each of the run's inner anchors' sections starts in `line`. */
  bounds: number[];
}

export interface OptimizeResult {
  runs: OptimizedRun[];
  before: number;
  after: number;
  /** Stretches the routing server couldn't check (busy or down): they keep their original points. */
  unchecked: number;
  checks: number;
}

export interface OptimizeOptions {
  onProgress?: (checks: number) => void;
  signal?: AbortSignal;
  maxChecks?: number;
}

/** Runs of two or more consecutive snapped, settled sections. */
export function optimizableRuns(r: Route): Run[] {
  const runs: Run[] = [];
  let i = 0;
  const good = (k: number) => r.segments[k]?.mode === 'snapped' && r.segments[k].status === 'ok';
  while (i < r.segments.length) {
    if (!good(i)) {
      i++;
      continue;
    }
    let j = i;
    while (good(j)) j++;
    if (j - i >= 2) {
      const line: LatLng[] = [];
      const bounds: number[] = [];
      for (let k = i; k < j; k++) {
        const g = r.segments[k].geometry;
        if (k > i) bounds.push(line.length && samePoint(line[line.length - 1], g[0], 0.05) ? line.length - 1 : line.length);
        for (const p of g) if (!line.length || !samePoint(line[line.length - 1], p, 0.05)) line.push(p);
      }
      if (line.length >= 2) runs.push({ from: i, to: j, line, bounds });
    }
    i = j;
  }
  return runs;
}

class Budget {
  checks = 0;
  errorsInARow = 0;
  constructor(readonly max: number) {}
  get spent(): boolean {
    return this.checks >= this.max || this.errorsInARow >= MAX_ERRORS_IN_A_ROW;
  }
}

type Check = { ok: true } | { ok: false; routed: LatLng[] } | { error: true };

function abortError(): DOMException {
  return new DOMException('Optimising cancelled', 'AbortError');
}

async function planRun(run: Run, routeFn: RouteFn, budget: Budget, opts: OptimizeOptions): Promise<{ cuts: number[]; unchecked: number }> {
  const { line } = run;
  const n = line.length;
  const cum = [0];
  for (let k = 1; k < n; k++) cum.push(cum[k - 1] + lineLength([line[k - 1], line[k]]));

  const verified = new Set<string>();
  const key = (i: number, j: number) => `${i}-${j}`;
  const cuts = new Set<number>();
  const fixed = new Set<number>(); // fallback points: never removed
  let unchecked = 0;

  const check = async (i: number, j: number): Promise<Check> => {
    if (opts.signal?.aborted) throw abortError();
    budget.checks++;
    opts.onProgress?.(budget.checks);
    let routed: LatLng[];
    try {
      routed = await routeFn(line[i], line[j]);
      budget.errorsInARow = 0;
    } catch {
      if (opts.signal?.aborted) throw abortError();
      budget.errorsInARow++;
      return { error: true };
    }
    const want = cum[j] - cum[i];
    const got = lineLength(routed);
    const ok =
      Math.abs(want - got) <= Math.max(MATCH_LEN_M, MATCH_LEN_FRAC * want) &&
      hausdorff(line.slice(i, j + 1), routed) <= MATCH_M;
    return ok ? { ok: true } : { ok: false, routed };
  };

  /**
   * Keep the original points inside a stretch we couldn't settle: because the server didn't answer
   * (counted as unchecked), or because the router won't follow it however it's split.
   */
  const fallback = (i: number, j: number, serverProblem: boolean) => {
    if (serverProblem) unchecked++;
    for (const b of run.bounds) if (b > i && b < j) (cuts.add(b), fixed.add(b));
  };

  /** Where to add a point so the router follows this stretch: where it strayed furthest from it. */
  const splitAt = (i: number, j: number, routed: LatLng[]): number | null => {
    let best = -1;
    let bestD = -1;
    let mid = -1;
    let midD = Infinity;
    const half = (cum[i] + cum[j]) / 2;
    for (let k = i + 1; k < j; k++) {
      if (cum[k] - cum[i] < MIN_GAP_M || cum[j] - cum[k] < MIN_GAP_M) continue;
      const d = distanceToLine(line[k], routed);
      if (d > bestD) (bestD = d), (best = k);
      if (Math.abs(cum[k] - half) < midD) (midD = Math.abs(cum[k] - half)), (mid = k);
    }
    if (best < 0) return null;
    // The router's line strays but ours doesn't (or only the length differs): split in the middle.
    return bestD >= MATCH_M ? best : mid;
  };

  // 1. Split until every stretch routes the same way (depth-first, start to finish).
  const stack: [number, number, number][] = [[0, n - 1, 0]];
  while (stack.length) {
    const [i, j, depth] = stack.pop()!;
    if (budget.spent) {
      fallback(i, j, true);
      continue;
    }
    const res = await check(i, j);
    if ('error' in res) {
      fallback(i, j, true);
      continue;
    }
    if (res.ok) {
      verified.add(key(i, j));
      continue;
    }
    const k = depth < MAX_DEPTH ? splitAt(i, j, res.routed) : null;
    if (k === null) {
      fallback(i, j, false);
      continue;
    }
    cuts.add(k);
    stack.push([k, j, depth + 1], [i, k, depth + 1]);
  }

  // 2. Drop points the router doesn't need after all.
  const pts = [0, ...[...cuts].sort((a, b) => a - b), n - 1];
  for (let m = 1; m < pts.length - 1 && !budget.spent; ) {
    const [prev, cur, next] = [pts[m - 1], pts[m], pts[m + 1]];
    if (fixed.has(cur) || !verified.has(key(prev, cur)) || !verified.has(key(cur, next))) {
      m++;
      continue;
    }
    const res = await check(prev, next);
    if ('ok' in res && res.ok) {
      verified.add(key(prev, next));
      pts.splice(m, 1);
    } else {
      m++;
    }
  }
  return { cuts: pts.slice(1, -1), unchecked };
}

export async function optimizePoints(r: Route, routeFn: RouteFn, opts: OptimizeOptions = {}): Promise<OptimizeResult> {
  const budget = new Budget(opts.maxChecks ?? MAX_CHECKS);
  const runs: OptimizedRun[] = [];
  let unchecked = 0;
  let after = r.anchors.length;
  for (const run of optimizableRuns(r)) {
    const plan = await planRun(run, routeFn, budget, opts);
    unchecked += plan.unchecked;
    after += plan.cuts.length - (run.to - run.from - 1);
    runs.push({ from: run.from, to: run.to, line: run.line, cuts: plan.cuts });
  }
  return { runs, before: r.anchors.length, after, unchecked, checks: budget.checks };
}
