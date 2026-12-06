import { describe, expect, it } from 'vitest';
import {
  densify,
  hausdorff,
  haversine,
  junctionSpurLength,
  lineLength,
  meanDistance,
  nearestPointOnLine,
  simplify,
} from '../src/geo/geometry';

const A = { lat: 51.9699, lon: 0.8724 };
// ~111 m north of A
const B = { lat: 51.9709, lon: 0.8724 };

describe('geometry', () => {
  it('haversine gives ~111 m per 0.001° latitude', () => {
    expect(haversine(A, B)).toBeGreaterThan(110);
    expect(haversine(A, B)).toBeLessThan(112);
  });

  it('lineLength sums legs', () => {
    expect(lineLength([A, B, A])).toBeCloseTo(2 * haversine(A, B), 6);
  });

  it('nearestPointOnLine projects onto the closest segment', () => {
    const p = { lat: 51.9704, lon: 0.8734 }; // east of the A-B line, level with its middle
    const r = nearestPointOnLine(p, [A, B]);
    expect(r.index).toBe(0);
    expect(r.t).toBeGreaterThan(0.45);
    expect(r.t).toBeLessThan(0.55);
    expect(r.point.lon).toBeCloseTo(0.8724, 6);
    expect(r.dist).toBeGreaterThan(60);
    expect(r.dist).toBeLessThan(75);
  });

  it('simplify drops nearly-collinear points and keeps corners', () => {
    const mid = { lat: 51.9704, lon: 0.87240001 };
    const corner = { lat: 51.9709, lon: 0.8740 };
    const out = simplify([A, mid, B, corner], 5);
    expect(out).toEqual([A, B, corner]);
  });

  it('densify caps gap length', () => {
    const d = densify([A, B], 10);
    for (let i = 1; i < d.length; i++) expect(haversine(d[i - 1], d[i])).toBeLessThanOrEqual(10.01);
    expect(d[0]).toEqual(A);
    expect(d[d.length - 1]).toEqual(B);
  });

  it('hausdorff detects a bulge', () => {
    const bulge = [A, { lat: 51.9704, lon: 0.8744 }, B];
    expect(hausdorff([A, B], bulge)).toBeGreaterThan(130);
    expect(hausdorff([A, B], [A, B])).toBeLessThan(0.01);
  });

  it('meanDistance is ~0 for identical lines', () => {
    expect(meanDistance([A, B], [A, B])).toBeLessThan(0.01);
  });

  describe('junctionSpurLength', () => {
    const J = { lat: 51.97, lon: 0.87 };
    const P = { lat: 51.9701, lon: 0.87 }; // 11 m spur from J
    const X = { lat: 51.969, lon: 0.87 };
    const Y = { lat: 51.969, lon: 0.871 };
    it('finds a short out-and-back at the junction', () => {
      expect(junctionSpurLength([X, J, P], [P, J, Y], 50)).toBe(1);
    });
    it('ignores long out-and-backs (intended)', () => {
      expect(junctionSpurLength([X, J, P], [P, J, Y], 5)).toBe(0);
    });
    it('returns 0 when there is no retrace', () => {
      expect(junctionSpurLength([X, J], [J, Y], 50)).toBe(0);
    });
  });
});
