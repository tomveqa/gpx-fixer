import { describe, expect, it } from 'vitest';
import { Library, newRouteId, statusChips, type RouteRecord } from '../src/library/library';
import { pendingSnap, routeFromPoints, type Route } from '../src/model/route';
import { MemoryKV } from '../src/storage/db';

const pts = [
  { lat: 52, lon: 0.87 },
  { lat: 52.001, lon: 0.87 },
  { lat: 52.002, lon: 0.87 },
];
const rec = (route: Route, over: Partial<RouteRecord> = {}): RouteRecord => ({
  id: newRouteId(),
  name: route.name,
  route,
  reference: null,
  updatedAt: Date.now(),
  exportedAt: null,
  dirty: true,
  ...over,
});

describe('statusChips', () => {
  it('describes what is left to do', () => {
    const r = routeFromPoints('A', pts);
    expect(statusChips(rec(r)).map((c) => c.label)).toEqual(['2 straight']);
    const flagged: Route = { ...r, segments: [{ ...pendingSnap(pts[0], pts[1]), status: 'flagged' }, { mode: 'snapped', geometry: [pts[1], pts[2]], status: 'ok' }] };
    expect(statusChips(rec(flagged)).map((c) => c.label)).toEqual(['1 to check']);
    const fixed: Route = { ...r, segments: r.segments.map((s) => ({ ...s, mode: 'snapped' as const })) };
    const done = statusChips(rec(fixed, { exportedAt: Date.UTC(2026, 11, 6), dirty: false })).map((c) => c.label);
    expect(done).toEqual(['Fixed ✓', 'Exported 6 Dec']);
    expect(statusChips(rec(fixed, { exportedAt: Date.UTC(2026, 11, 6), dirty: true })).map((c) => c.label)).toEqual(['Fixed ✓']);
  });
});

describe('Library', () => {
  it('lists most recent first, renames and deletes', async () => {
    const lib = new Library(new MemoryKV());
    const a = rec(routeFromPoints('Nayland', pts), { updatedAt: 1 });
    const b = rec(routeFromPoints('Dedham', pts), { updatedAt: 2 });
    await lib.save(a);
    await lib.save(b);
    expect((await lib.list()).map((r) => r.name)).toEqual(['Dedham', 'Nayland']);
    const renamed = await lib.rename(a.id, 'Nayland 19');
    expect(renamed!.route.name).toBe('Nayland 19');
    expect((await lib.list())[0].name).toBe('Nayland 19');
    await lib.delete(b.id);
    expect(await lib.list()).toHaveLength(1);
  });
});
