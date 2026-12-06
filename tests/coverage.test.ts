import { describe, expect, it } from 'vitest';
import type { LatLng } from '../src/geo/geometry';
import { routeCoverage } from '../src/paths/coverage';

const P = (lat: number, lon: number): LatLng => ({ lat, lon });

describe('routeCoverage', () => {
  // ~222 m straight north
  const line = [P(52.0, 0.87), P(52.002, 0.87)];

  it('splits a route that is half on a footpath', () => {
    const c = routeCoverage(line, (p) => (p.lat < 52.001 ? 'footpath' : null));
    expect(c.total).toBeGreaterThan(220);
    expect(c.metres.footpath / c.total).toBeGreaterThan(0.45);
    expect(c.metres.footpath / c.total).toBeLessThan(0.55);
    expect(c.runs.map((r) => r.kind)).toEqual(['footpath', null]);
    // runs join up without a gap
    expect(c.runs[0].points.at(-1)).toEqual(c.runs[1].points[0]);
  });

  it('tells bridleways and byways apart', () => {
    const c = routeCoverage(line, (p) => (p.lat < 52.001 ? 'bridleway' : 'byway'));
    expect(c.metres.bridleway).toBeGreaterThan(100);
    expect(c.metres.byway).toBeGreaterThan(100);
    expect(c.metres.footpath).toBe(0);
  });

  it('handles an empty route', () => {
    expect(routeCoverage([], () => null)).toEqual({
      runs: [],
      metres: { footpath: 0, bridleway: 0, byway: 0, none: 0 },
      total: 0,
    });
  });
});
