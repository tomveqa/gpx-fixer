import { describe, expect, it } from 'vitest';
import { haversine, type LatLng } from '../src/geo/geometry';
import { parseGpx } from '../src/gpx/parse';
import { History } from '../src/model/history';
import {
  appendAnchor,
  deleteAnchor,
  deleteRange,
  emptyRoute,
  insertAnchor,
  isLoop,
  moveAnchor,
  replaceRangeWithTrace,
  reverseRoute,
  routeFromPoints,
  routeLine,
  setSegmentMode,
  setStart,
  snapAll,
  snapRange,
  straightenRange,
  translateRange,
  trimSpurs,
  type Route,
} from '../src/model/route';
import { fixture } from './fixtures';

const P = (lat: number, lon: number): LatLng => ({ lat, lon });
// Four points ~111 m apart going north
const pts = [P(52.0, 0.87), P(52.001, 0.87), P(52.002, 0.87), P(52.003, 0.87)];

function snappedSeg(geometry: LatLng[]) {
  return { mode: 'snapped' as const, geometry, status: 'ok' as const };
}

function checkInvariants(r: Route) {
  expect(r.segments.length).toBe(Math.max(0, r.anchors.length - 1));
}

describe('routeFromPoints', () => {
  it('treats the sparse Nayland file as anchors joined by straight lines', () => {
    const g = parseGpx(fixture('nayland-19.gpx'));
    const r = routeFromPoints(g.name, g.points);
    expect(r.anchors).toHaveLength(60);
    expect(r.segments.every((s) => s.mode === 'straight')).toBe(true);
    expect(routeLine(r)).toHaveLength(60);
    expect(isLoop(r)).toBe(true);
    checkInvariants(r);
  });

  it('simplifies a dense recording but keeps its full geometry', () => {
    const dense: LatLng[] = [];
    for (let i = 0; i <= 200; i++) dense.push(P(52 + i * 0.00005, 0.87 + (i > 100 ? (i - 100) * 0.00005 : 0)));
    const r = routeFromPoints('rec', dense);
    expect(r.anchors.length).toBeLessThan(10);
    expect(r.segments.every((s) => s.mode === 'recording')).toBe(true);
    expect(routeLine(r)).toHaveLength(201);
    checkInvariants(r);
  });
});

describe('point edits', () => {
  const r = routeFromPoints('t', pts);

  it('moveAnchor updates neighbours and keeps snapped segments snapped (pending)', () => {
    const r2 = { ...r, segments: [snappedSeg([pts[0], P(52.0005, 0.8701), pts[1]]), ...r.segments.slice(1)] };
    const m = moveAnchor(r2, 1, P(52.001, 0.871));
    expect(m.segments[0]).toMatchObject({ mode: 'snapped', status: 'pending' });
    expect(m.segments[1]).toMatchObject({ mode: 'straight', status: 'ok' });
    expect(m.segments[1].geometry[0]).toEqual(P(52.001, 0.871));
    expect(r2.anchors[1]).toEqual(pts[1]); // immutable
  });

  it('insertAnchor splits a segment without changing its shape', () => {
    const geom = [pts[0], P(52.0005, 0.8705), pts[1]];
    const r2 = { ...r, segments: [snappedSeg(geom), ...r.segments.slice(1)] };
    const { route, index } = insertAnchor(r2, 0, P(52.00025, 0.8703));
    expect(index).toBe(1);
    expect(route.anchors).toHaveLength(5);
    expect(routeLine(route)).toHaveLength(routeLine(r2).length + 1);
    expect(route.segments[0].status).toBe('ok');
    checkInvariants(route);
  });

  it('deleteAnchor joins neighbours; ends just drop', () => {
    const d = deleteAnchor(r, 1);
    expect(d.anchors).toEqual([pts[0], pts[2], pts[3]]);
    expect(d.segments[0].geometry).toEqual([pts[0], pts[2]]);
    checkInvariants(d);
    const first = deleteAnchor(r, 0);
    expect(first.anchors[0]).toEqual(pts[1]);
    checkInvariants(first);
    const last = deleteAnchor(r, 3);
    expect(last.anchors).toHaveLength(3);
    checkInvariants(last);
  });

  it('appendAnchor builds a route from nothing', () => {
    let e = emptyRoute();
    e = appendAnchor(e, pts[0], true);
    expect(e.segments).toHaveLength(0);
    e = appendAnchor(e, pts[1], true);
    expect(e.segments[0]).toMatchObject({ mode: 'snapped', status: 'pending' });
    checkInvariants(e);
  });
});

describe('segment and range edits', () => {
  const r = routeFromPoints('t', pts);

  it('snapAll marks straight segments pending', () => {
    const s = snapAll(r);
    expect(s.segments.every((x) => x.status === 'pending' && x.mode === 'snapped')).toBe(true);
  });

  it('setSegmentMode toggles one segment', () => {
    const s = setSegmentMode(snapAll(r), 1, 'straight');
    expect(s.segments[1].mode).toBe('straight');
    expect(s.segments[0].mode).toBe('snapped');
  });

  it('deleteRange cuts out the middle (indices in either order)', () => {
    const d = deleteRange(r, 3, 0, false);
    expect(d.anchors).toEqual([pts[0], pts[3]]);
    checkInvariants(d);
  });

  it('straightenRange / snapRange affect only the range', () => {
    const s = snapRange(r, 1, 3);
    expect(s.segments.map((x) => x.status)).toEqual(['ok', 'pending', 'pending']);
    const t = straightenRange(s, 1, 2);
    expect(t.segments.map((x) => x.mode)).toEqual(['straight', 'straight', 'snapped']);
  });

  it('translateRange moves the block and reconnects the ends', () => {
    const m = translateRange(r, 1, 2, 0, 0.001);
    expect(m.anchors[1].lon).toBeCloseTo(0.871, 9);
    expect(m.anchors[2].lon).toBeCloseTo(0.871, 9);
    expect(m.anchors[0]).toEqual(pts[0]);
    expect(m.segments[0].geometry[1]).toEqual(m.anchors[1]);
    expect(m.segments[2].geometry[0]).toEqual(m.anchors[2]);
    checkInvariants(m);
  });

  it('replaceRangeWithTrace splices the recording, in either direction', () => {
    // A recording that wiggles east of the route
    const trace = [P(51.9995, 0.8702), P(52.0015, 0.8704), P(52.0025, 0.8702), P(52.0035, 0.8702)];
    const out = replaceRangeWithTrace(r, 0, 2, trace)!;
    expect(out.anchors).toEqual([pts[0], pts[2], pts[3]]);
    expect(out.segments[0].mode).toBe('recording');
    expect(out.segments[0].geometry.some((p) => p.lon > 0.8703)).toBe(true);
    checkInvariants(out);

    const rev = replaceRangeWithTrace(r, 0, 2, trace.slice().reverse())!;
    expect(rev.segments[0].geometry[0]).toEqual(pts[0]);
    expect(rev.segments[0].geometry.at(-1)).toEqual(pts[2]);
  });

  it('replaceRangeWithTrace refuses a trace that is nowhere near', () => {
    expect(replaceRangeWithTrace(r, 0, 2, [P(53, 1), P(53.1, 1)])).toBeNull();
  });
});

describe('whole-route edits', () => {
  it('reverseRoute', () => {
    const r = routeFromPoints('t', pts);
    const v = reverseRoute(r);
    expect(v.anchors[0]).toEqual(pts[3]);
    expect(v.segments[0].geometry).toEqual([pts[3], pts[2]]);
  });

  it('setStart rotates a loop', () => {
    // finish is ~35 m from the start, like the Nayland file
    const loop = [P(52, 0.87), P(52.001, 0.87), P(52.001, 0.871), P(52, 0.871), P(52.0003, 0.8702)];
    const r = routeFromPoints('loop', loop);
    const s = setStart(r, 2);
    expect(s.anchors[0]).toEqual(loop[2]);
    expect(s.anchors.at(-1)).toEqual(loop[2]);
    expect(s.anchors).toHaveLength(6); // gap closed with an extra section
    checkInvariants(s);
    // Sections join up end to end with no jumps
    for (let i = 0; i < s.segments.length - 1; i++) {
      expect(haversine(s.segments[i].geometry.at(-1)!, s.segments[i + 1].geometry[0])).toBeLessThan(0.1);
    }
  });

  it('trimSpurs removes a short out-and-back at a junction', () => {
    const J = P(52.0005, 0.8705);
    const S = P(52.0005, 0.8706); // spur end ~7 m away
    const r: Route = {
      name: 't',
      anchors: [pts[0], S, pts[1]],
      original: [],
      segments: [snappedSeg([pts[0], J, S]), snappedSeg([S, J, pts[1]])],
    };
    const t = trimSpurs(r);
    expect(t.segments[0].geometry).toEqual([pts[0], J]);
    expect(t.segments[1].geometry).toEqual([J, pts[1]]);
    expect(trimSpurs(t)).toBe(t); // idempotent
  });
});

describe('History', () => {
  it('undo / redo / replace', () => {
    const h = new History(1);
    h.push(2);
    h.push(3);
    h.replace(4);
    expect(h.undo()).toBe(true);
    expect(h.present).toBe(2);
    expect(h.redo()).toBe(true);
    expect(h.present).toBe(4);
    h.undo();
    h.push(9);
    expect(h.canRedo).toBe(false);
  });
});
