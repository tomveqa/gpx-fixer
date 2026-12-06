import { describe, expect, it, vi } from 'vitest';
import type { LatLng } from '../src/geo/geometry';
import { pendingSnap, routeFromPoints, snapAll, type Route } from '../src/model/route';
import { parseBrouterGeojson, Router, RoutingError } from '../src/routing/brouter';
import { reviewSnap } from '../src/routing/review';
import { applySnapResult, Snapper } from '../src/routing/snapper';

const P = (lat: number, lon: number): LatLng => ({ lat, lon });
const A = P(52.0, 0.87);
const B = P(52.001, 0.87); // 111 m north

const geojson = (pts: LatLng[]) => ({
  type: 'FeatureCollection',
  features: [{ geometry: { type: 'LineString', coordinates: pts.map((p) => [p.lon, p.lat, 12]) } }],
});

describe('reviewSnap', () => {
  it('passes a path that follows the line closely', () => {
    expect(reviewSnap(A, B, [A, P(52.0005, 0.87005), B]).flagged).toBe(false);
  });

  it('flags a big detour', () => {
    const detour = [A, P(52.0, 0.874), P(52.001, 0.874), B]; // ~270 m east and back
    const r = reviewSnap(A, B, detour);
    expect(r.flagged).toBe(true);
    expect(r.note).toMatch(/longer/);
    expect(r.note).toMatch(/strays/);
  });

  it('flags an anchor that is far from any path', () => {
    const r = reviewSnap(A, B, [P(52.0, 0.8708), P(52.001, 0.8708)]);
    expect(r.flagged).toBe(true);
    expect(r.note).toMatch(/nearest path/);
  });
});

describe('Router', () => {
  it('parses BRouter GeoJSON', () => {
    expect(parseBrouterGeojson(geojson([A, B]))).toEqual([
      { ...A, ele: 12 },
      { ...B, ele: 12 },
    ]);
    expect(() => parseBrouterGeojson({})).toThrow(RoutingError);
  });

  it('caches identical requests', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(geojson([A, B]))));
    const r = new Router(f as unknown as typeof fetch, 1, 0);
    await Promise.all([r.route(A, B), r.route(A, B)]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain('profile=hiking-mountain');
  });

  it('reports router errors without retrying', async () => {
    const f = vi.fn(async () => new Response('target island detected', { status: 500 }));
    const r = new Router(f as unknown as typeof fetch, 1, 0, [1]);
    await expect(r.route(A, B)).rejects.toThrow('target island detected');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('backs off and retries when the server is busy', async () => {
    let n = 0;
    const f = vi.fn(async () =>
      n++ === 0 ? new Response('Forbidden', { status: 403 }) : new Response(JSON.stringify(geojson([A, B]))),
    );
    const r = new Router(f as unknown as typeof fetch, 1, 0, [1]);
    await expect(r.route(A, B)).resolves.toHaveLength(2);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('gives a plain message when the server stays busy', async () => {
    const f = vi.fn(async () => new Response('Forbidden', { status: 403 }));
    const r = new Router(f as unknown as typeof fetch, 1, 0, [1, 1]);
    await expect(r.route(A, B)).rejects.toThrow(/busy/);
    expect(f).toHaveBeenCalledTimes(3);
  });
});

describe('applySnapResult', () => {
  const base: Route = { name: 't', anchors: [A, B], original: [A, B], segments: [pendingSnap(A, B)] };

  it('fills a pending segment and reviews it', () => {
    const r = applySnapResult(base, A, B, { line: [A, P(52.0005, 0.87003), B] });
    expect(r.segments[0]).toMatchObject({ mode: 'snapped', status: 'ok' });
    expect(r.segments[0].geometry).toHaveLength(3);
  });

  it('marks failures', () => {
    const r = applySnapResult(base, A, B, { error: 'no route' });
    expect(r.segments[0]).toMatchObject({ status: 'failed', note: 'no route' });
  });

  it('ignores results for anchors that have since moved', () => {
    expect(applySnapResult(base, A, P(52.002, 0.87), { line: [A, B] })).toBe(base);
  });
});

describe('Snapper', () => {
  it('snaps all pending segments of a route in the background', async () => {
    const route = snapAll(routeFromPoints('t', [A, B, P(52.002, 0.87)]));
    let current = route;
    const f = vi.fn(async (url: string) => {
      const m = /lonlats=([\d.]+),([\d.]+)\|([\d.]+),([\d.]+)/.exec(url)!;
      return new Response(JSON.stringify(geojson([P(+m[2], +m[1]), P(+m[4], +m[3])])));
    });
    const snapper = new Snapper(
      new Router(f as unknown as typeof fetch, 1, 0),
      () => current,
      (r) => (current = r),
      () => 'hiking-mountain',
    );
    snapper.sync();
    await vi.waitFor(() => expect(current.segments.every((s) => s.status === 'ok')).toBe(true));
    expect(f).toHaveBeenCalledTimes(2);
  });
});
