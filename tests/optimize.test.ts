import { describe, expect, it, vi } from 'vitest';
import { densify, type LatLng } from '../src/geo/geometry';
import { applyOptimized, routeLine, straightSegment, type Route, type Segment } from '../src/model/route';
import { optimizableRuns, optimizePoints, type RouteFn } from '../src/routing/optimize';

const P = (lat: number, lon: number): LatLng => ({ lat, lon });
const NORTH_100M = 100 / 111195; // degrees of latitude per 100 m
const EAST_100M = 100 / (111195 * Math.cos((52 * Math.PI) / 180));

/** A snapped route along `line` with an anchor every `every` vertices. */
function snappedRoute(line: LatLng[], every: number): Route {
  const idx: number[] = [];
  for (let i = 0; i < line.length - 1; i += every) idx.push(i);
  idx.push(line.length - 1);
  const segments: Segment[] = idx.slice(1).map((end, k) => ({ mode: 'snapped', status: 'ok', geometry: line.slice(idx[k], end + 1) }));
  return { name: 't', anchors: idx.map((i) => line[i]), segments, original: [] };
}

/** Open ground: the router always goes in a straight line. */
const straightRouter: RouteFn = async (a, b) => densify([a, b], 20);

// 1 km due north, a vertex every 25 m.
const northLine = densify([P(52, 0.87), P(52 + 10 * NORTH_100M, 0.87)], 25);
// 500 m east, then 500 m north: an L.
const corner = P(52, 0.87 + 5 * EAST_100M);
const lLine = densify([P(52, 0.87), corner, P(52 + 5 * NORTH_100M, corner.lon)], 25);

describe('optimizePoints', () => {
  it('needs only the ends for a route the router follows anyway', async () => {
    const r = snappedRoute(northLine, 4); // a point every 100 m
    const res = await optimizePoints(r, straightRouter);
    expect(res.before).toBe(r.anchors.length);
    expect(res.before).toBeGreaterThan(10);
    expect(res.after).toBe(2);
    const out = applyOptimized(r, res.runs);
    expect(out.anchors).toHaveLength(2);
    expect(routeLine(out)).toEqual(routeLine(r));
  });

  it('keeps a point at the corner where the router would cut across', async () => {
    const r = snappedRoute(lLine, 4);
    const res = await optimizePoints(r, straightRouter);
    expect(res.after).toBe(3);
    const out = applyOptimized(r, res.runs);
    expect(out.anchors[1].lat).toBeCloseTo(corner.lat, 5);
    expect(out.anchors[1].lon).toBeCloseTo(corner.lon, 5);
    expect(routeLine(out)).toEqual(routeLine(r));
    expect(out.segments.every((s) => s.mode === 'snapped' && s.status === 'ok')).toBe(true);
  });

  it('keeps the original points when the router is unavailable', async () => {
    const r = snappedRoute(lLine, 4);
    const failing = vi.fn(async () => {
      throw new Error('busy');
    });
    const res = await optimizePoints(r, failing);
    expect(res.after).toBe(res.before);
    expect(res.unchecked).toBe(1);
    const out = applyOptimized(r, res.runs);
    expect(out.anchors).toHaveLength(r.anchors.length);
    expect(routeLine(out)).toEqual(routeLine(r));
  });

  it('leaves straight sections and their points alone', async () => {
    const a = snappedRoute(northLine, 4);
    const end = a.anchors[a.anchors.length - 1];
    const extra = P(end.lat, end.lon + EAST_100M);
    const r: Route = { ...a, anchors: [...a.anchors, extra], segments: [...a.segments, straightSegment(end, extra)] };
    expect(optimizableRuns(r)).toHaveLength(1);
    const res = await optimizePoints(r, straightRouter);
    const out = applyOptimized(r, res.runs);
    expect(out.anchors).toHaveLength(3);
    expect(out.segments.at(-1)!.mode).toBe('straight');
    expect(routeLine(out)).toEqual(routeLine(r));
  });

  it('stops when cancelled', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(optimizePoints(snappedRoute(lLine, 4), straightRouter, { signal: ctl.signal })).rejects.toThrow(/cancelled/);
  });

  it('stays within its request budget', async () => {
    // A zig-zag the straight router can never reproduce.
    const zig = Array.from({ length: 41 }, (_, i) => P(52 + (i * NORTH_100M) / 4, 0.87 + (i % 2) * EAST_100M * 0.3));
    const r = snappedRoute(zig, 2);
    const calls = vi.fn(straightRouter);
    const res = await optimizePoints(r, calls, { maxChecks: 10 });
    expect(calls).toHaveBeenCalledTimes(10);
    expect(routeLine(applyOptimized(r, res.runs))).toEqual(routeLine(r));
  });
});
