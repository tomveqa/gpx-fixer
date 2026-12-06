import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { distanceToLine } from '../src/geo/geometry';
import { parseGpx } from '../src/gpx/parse';
import { routeFromPoints, routeLine, thinRoute, type Route } from '../src/model/route';

// A route that was snapped to paths and exported: 273 points following the paths.
const dense = parseGpx(readFileSync('tests/fixtures/chappel-fixed.gpx', 'utf8')).points;
const snapped = (): Route => {
  const r = routeFromPoints('Chappel', [dense[0], dense[120], dense[dense.length - 1]]);
  return {
    ...r,
    segments: [
      { mode: 'snapped', status: 'ok', geometry: dense.slice(0, 121) },
      { mode: 'snapped', status: 'ok', geometry: dense.slice(120) },
    ],
  };
};

describe('thinRoute', () => {
  it('keeps the fewest points that stay within the distance of the path', () => {
    const r = snapped();
    const before = routeLine(r).length;
    const counts = [1, 3, 5].map((m) => routeLine(thinRoute(r, m)).length);
    expect(before).toBe(273);
    expect(counts[0]).toBeGreaterThan(counts[1]);
    expect(counts[1]).toBeGreaterThan(counts[2]);
    expect(counts[1]).toBeGreaterThan(115);
    expect(counts[1]).toBeLessThan(145);
  });

  it('never strays further than the distance, and only uses existing points', () => {
    const r = snapped();
    for (const m of [1, 3, 5]) {
      const line = routeLine(thinRoute(r, m));
      for (const p of dense) expect(distanceToLine(p, line)).toBeLessThanOrEqual(m + 0.01);
      for (const p of line) expect(dense).toContainEqual(p);
    }
  });

  it('keeps your points, section ends and statuses; leaves straight sections alone', () => {
    const r = snapped();
    const t = thinRoute(r, 3);
    expect(t.anchors).toEqual(r.anchors);
    t.segments.forEach((s, i) => {
      expect(s.geometry[0]).toEqual(r.segments[i].geometry[0]);
      expect(s.geometry.at(-1)).toEqual(r.segments[i].geometry.at(-1));
      expect(s.status).toBe(r.segments[i].status);
    });
    const straight = routeFromPoints('S', [dense[0], dense[50], dense[100]]);
    expect(thinRoute(straight, 3)).toBe(straight);
  });

  it('changes nothing the second time', () => {
    const once = thinRoute(snapped(), 3);
    expect(thinRoute(once, 3)).toBe(once);
  });
});
