import { densify, haversine, type LatLng } from '../geo/geometry';
import type { PathKind } from './overpass';

/** Public rights of way, the kinds the route is checked against. */
export type RightOfWay = 'footpath' | 'bridleway' | 'byway';
export const RIGHTS_OF_WAY: ReadonlySet<PathKind> = new Set<PathKind>(['footpath', 'bridleway', 'byway']);

export interface CoverageRun {
  kind: RightOfWay | null;
  points: LatLng[];
}

export interface Coverage {
  runs: CoverageRun[];
  /** metres of route on each right of way, plus `none` for everything else */
  metres: Record<RightOfWay | 'none', number>;
  total: number;
}

/** Finds which right of way (if any) a point is on. */
export type KindAt = (p: LatLng) => RightOfWay | null;

/**
 * Walks the route every `stepM` metres and records whether each stretch is on a public
 * footpath, bridleway or byway, grouping consecutive points into runs.
 */
export function routeCoverage(line: readonly LatLng[], kindAt: KindAt, stepM = 5): Coverage {
  const metres: Coverage['metres'] = { footpath: 0, bridleway: 0, byway: 0, none: 0 };
  const runs: CoverageRun[] = [];
  const pts = densify(line, stepM);
  if (pts.length < 2) return { runs, metres, total: 0 };

  let prevKind = kindAt(pts[0]);
  let run: CoverageRun = { kind: prevKind, points: [pts[0]] };
  for (let i = 1; i < pts.length; i++) {
    const k = kindAt(pts[i]);
    const d = haversine(pts[i - 1], pts[i]);
    // A step counts as on a right of way only if both ends are on the same one.
    metres[k !== null && k === prevKind ? k : 'none'] += d;
    if (k === run.kind) {
      run.points.push(pts[i]);
    } else {
      run.points.push(pts[i]); // runs share their joining point so they draw without gaps
      runs.push(run);
      run = { kind: k, points: [pts[i]] };
    }
    prevKind = k;
  }
  if (run.points.length > 1) runs.push(run);
  const total = metres.footpath + metres.bridleway + metres.byway + metres.none;
  return { runs, metres, total };
}
