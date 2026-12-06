import { describe, expect, it } from 'vitest';
import { bearing, pointsAlong, type LatLng } from '../src/geo/geometry';
import { RouteMarkers } from '../src/map/markers';

const NORTH_100M = 100 / 111195;
const A: LatLng = { lat: 52, lon: 0.87 };
const north5k: LatLng[] = [A, { lat: 52 + 50 * NORTH_100M, lon: 0.87 }];

describe('bearing and pointsAlong', () => {
  it('knows north from east', () => {
    expect(bearing(A, { lat: 52.01, lon: 0.87 })).toBeCloseTo(0, 3);
    expect(bearing(A, { lat: 52, lon: 0.88 })).toBeCloseTo(90, 1);
    expect(bearing(A, { lat: 51.99, lon: 0.87 })).toBeCloseTo(180, 3);
  });

  it('places points at whole distances along the line', () => {
    const pts = pointsAlong(north5k, 1000);
    expect(pts.map((p) => p.d)).toEqual([1000, 2000, 3000, 4000, 5000]);
    expect(pts[1].point.lat).toBeCloseTo(52 + 20 * NORTH_100M, 6);
  });
});

describe('RouteMarkers', () => {
  it('puts a marker every mile or km, and arrows between', () => {
    const m = new RouteMarkers();
    m.render(north5k, 'km');
    expect(m.distance.getLayers()).toHaveLength(5);
    m.render(north5k, 'mi');
    expect(m.distance.getLayers()).toHaveLength(3); // 5 km ≈ 3.1 mi
    expect(m.arrows.getLayers().length).toBeGreaterThan(8);
  });
});
