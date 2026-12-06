import { haversine, hausdorff, lineLength, type LatLng } from '../geo/geometry';

export const REVIEW_RULES = {
  /** snapped length more than this × the straight-line length … */
  ratio: 1.5,
  /** … and at least this many metres longer */
  minExtraM: 60,
  /** always flag if this many metres longer */
  maxExtraM: 200,
  /** flag if the snapped line strays this far from the original line */
  maxDeviationM: 75,
  /** flag if the path starts/ends this far from the anchor (anchor not near any path) */
  maxAnchorGapM: 40,
};

export interface Review {
  flagged: boolean;
  note?: string;
}

/**
 * Decides whether a freshly snapped section changed the route enough that the user should check it.
 * `original` is what the section looked like before (usually the straight line between anchors).
 */
export function reviewSnap(
  a: LatLng,
  b: LatLng,
  snapped: readonly LatLng[],
  original: readonly LatLng[] = [a, b],
  rules = REVIEW_RULES,
): Review {
  const straight = haversine(a, b);
  const len = lineLength(snapped);
  const extra = len - straight;
  const reasons: string[] = [];

  if ((len > straight * rules.ratio && extra > rules.minExtraM) || extra > rules.maxExtraM) {
    reasons.push(`path is ${Math.round(extra)} m longer than before`);
  }
  const dev = hausdorff(original, snapped);
  if (dev > rules.maxDeviationM) reasons.push(`strays up to ${Math.round(dev)} m from the original line`);

  const gap = Math.max(haversine(a, snapped[0]), haversine(b, snapped[snapped.length - 1]));
  if (gap > rules.maxAnchorGapM) reasons.push(`a point is ${Math.round(gap)} m from the nearest path`);

  return reasons.length ? { flagged: true, note: reasons.join('; ') } : { flagged: false };
}
