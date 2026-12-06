import { beforeEach, describe, expect, it } from 'vitest';
import { densify, type LatLng } from '../src/geo/geometry';
import { keepFix, type Fix } from '../src/location/locator';
import { clock, WalkRecorder } from '../src/location/walk';
import { joinRoutes, routeFromPoints, routeFromWalk, routeLine } from '../src/model/route';

const NORTH_10M = 10 / 111195;
const fix = (i: number, accuracy = 8, time = i * 5000): Fix => ({ lat: 52 + i * NORTH_10M, lon: 0.87, accuracy, time });

describe('keepFix', () => {
  it('drops inaccurate fixes and jitter while standing still', () => {
    expect(keepFix(null, fix(0))).toBe(true);
    expect(keepFix(null, fix(0, 60))).toBe(false);
    expect(keepFix(fix(0), { ...fix(0), lat: fix(0).lat + NORTH_10M / 5 })).toBe(false); // 2 m
    expect(keepFix(fix(0), fix(1))).toBe(true); // 10 m
  });
});

describe('WalkRecorder', () => {
  beforeEach(() => localStorage.clear());

  it('times the walk, leaving out pauses', () => {
    let t = 0;
    const w = WalkRecorder.start(false, () => t);
    t = 60_000;
    w.pause();
    t = 600_000;
    expect(w.elapsedMs).toBe(60_000);
    w.resume();
    t = 630_000;
    expect(w.elapsedMs).toBe(90_000);
    expect(clock(w.elapsedMs)).toBe('1:30');
    expect(clock(3_909_000)).toBe('1:05:09');
  });

  it('records only while walking and survives a reload, paused', () => {
    let t = 0;
    const w = WalkRecorder.start(true, () => t);
    expect(w.add(fix(0))).toBe(true);
    t = 10_000;
    expect(w.add(fix(1))).toBe(true);
    w.pause();
    expect(w.add(fix(2))).toBe(false);
    const back = WalkRecorder.restore(() => t)!;
    expect(back.state.points).toHaveLength(2);
    expect(back.state.continueRoute).toBe(true);
    expect(back.paused).toBe(true);
    expect(back.distance).toBeCloseTo(10, 0);
    back.clear();
    expect(WalkRecorder.restore()).toBeNull();
  });
});

describe('walk → route', () => {
  // 600 m: north, then east. GPS fixes every ~60 m (sparse, as phones sometimes give).
  const corner: LatLng = { lat: 52 + 30 * NORTH_10M, lon: 0.87 };
  const walk = densify([{ lat: 52, lon: 0.87 }, corner, { lat: corner.lat, lon: 0.87 + 300 / 68500 }], 60);

  it('keeps a sparse walk as walked', () => {
    const r = routeFromWalk('W', walk, false);
    expect(r.segments.every((s) => s.mode === 'recording')).toBe(true);
    expect(routeLine(r)).toHaveLength(walk.length);
  });

  it('sketches a walk to be snapped with a point at each bend', () => {
    const r = routeFromWalk('W', walk, true);
    expect(r.anchors).toHaveLength(3);
    expect(r.segments.every((s) => s.status === 'pending')).toBe(true);
    expect(r.original).toHaveLength(walk.length);
  });

  it('carries an existing route on from its finish', () => {
    const a = routeFromPoints('Mine', [walk[0], walk[1]]);
    const b = routeFromWalk('W', walk.slice(2), false);
    const j = joinRoutes(a, b, true);
    expect(j.name).toBe('Mine');
    expect(j.anchors).toHaveLength(a.anchors.length + b.anchors.length);
    expect(j.segments).toHaveLength(j.anchors.length - 1);
    expect(j.segments[a.segments.length].status).toBe('pending');
  });
});
