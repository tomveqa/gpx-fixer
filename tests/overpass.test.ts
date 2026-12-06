import { describe, expect, it, vi } from 'vitest';
import { classify, parseOverpass, PathStore, tilesFor, type PathStoreOptions } from '../src/paths/overpass';
import { MemoryTileCache } from '../src/paths/tileCache';

const sample = {
  elements: [
    {
      type: 'way',
      id: 1,
      tags: { highway: 'footway', designation: 'public_footpath', name: 'Stour Valley Path' },
      geometry: [
        { lat: 51.97, lon: 0.87 },
        { lat: 51.971, lon: 0.87 },
      ],
    },
    { type: 'way', id: 2, tags: { highway: 'residential' }, geometry: [{ lat: 51.96, lon: 0.86 }] }, // too short
    { type: 'node', id: 3 },
  ],
};

describe('overpass', () => {
  it('classifies rights of way like an OS map', () => {
    expect(classify({ highway: 'footway', designation: 'public_footpath' })).toBe('footpath');
    expect(classify({ highway: 'track', designation: 'public_bridleway' })).toBe('bridleway');
    expect(classify({ highway: 'track', designation: 'byway_open_to_all_traffic' })).toBe('byway');
    expect(classify({ highway: 'track' })).toBe('track');
    expect(classify({ highway: 'path' })).toBe('path');
    expect(classify({ highway: 'residential' })).toBe('road');
  });

  it('parses ways with geometry only', () => {
    const ways = parseOverpass(sample);
    expect(ways).toHaveLength(1);
    expect(ways[0]).toMatchObject({ id: 1, kind: 'footpath', name: 'Stour Valley Path' });
  });

  it('tilesFor covers the box', () => {
    expect(tilesFor(51.955, 0.848, 51.972, 0.884)).toHaveLength(2 * 2);
  });

  const BOX = [51.965, 0.865, 51.975, 0.875] as const; // one tile
  const ok = () => new Response(JSON.stringify(sample));
  const mkStore = (f: unknown, extra: Partial<PathStoreOptions> = {}) =>
    new PathStore({ fetchFn: f as typeof fetch, retryDelayMs: 1, ...extra });

  it('loads tiles once and snaps to the nearest path', async () => {
    const f = vi.fn(async () => ok());
    const store = mkStore(f);
    await store.load(...BOX);
    await store.load(...BOX);
    expect(f).toHaveBeenCalledTimes(1);
    const hit = store.nearest({ lat: 51.9705, lon: 0.8702 }, 25);
    expect(hit?.way.id).toBe(1);
    expect(hit!.point.lon).toBeCloseTo(0.87, 6);
    expect(store.nearest({ lat: 51.9705, lon: 0.873 }, 25)).toBeNull();
    expect(store.nearest({ lat: 51.9705, lon: 0.8702 }, 25, new Set(['bridleway']))).toBeNull();
  });

  it('skips a server that answers 200 with an HTML error page', async () => {
    let n = 0;
    const f = vi.fn(async () => (n++ === 0 ? new Response('<html>runtime error</html>') : ok()));
    expect((await mkStore(f).load(...BOX)).ways).toHaveLength(1);
  });

  it('reports a tile it could not load after trying every server', async () => {
    const f = vi.fn(async () => new Response('busy', { status: 504 }));
    const r = await mkStore(f).load(...BOX);
    expect(r).toEqual({ ways: [], failed: 1 });
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('retries a busy server', async () => {
    let n = 0;
    const f = vi.fn(async () => (n++ === 0 ? new Response('busy', { status: 429 }) : ok()));
    expect((await mkStore(f).load(...BOX)).ways).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('saved footpath data', () => {
  const BOX = [51.965, 0.865, 51.975, 0.875] as const;
  const ok = () => new Response(JSON.stringify(sample));
  const DAY = 24 * 3600 * 1000;

  it('uses the saved copy on the next visit without downloading', async () => {
    const cache = new MemoryTileCache();
    const f1 = vi.fn(async () => ok());
    await new PathStore({ fetchFn: f1 as unknown as typeof fetch, cache }).load(...BOX);
    expect((await cache.stats()).tiles).toBe(1);

    const f2 = vi.fn(async () => ok());
    const second = new PathStore({ fetchFn: f2 as unknown as typeof fetch, cache });
    expect((await second.load(...BOX)).ways).toHaveLength(1);
    expect(f2).not.toHaveBeenCalled();
  });

  it('shows a stale saved copy at once, then refreshes it quietly', async () => {
    const cache = new MemoryTileCache();
    const old = Date.now() - 61 * DAY;
    await cache.put('1299,21', { ways: [], fetchedAt: old }); // empty, old copy of the tile
    const f = vi.fn(async () => ok());
    const store = new PathStore({ fetchFn: f as unknown as typeof fetch, cache });
    const updated = new Promise<void>((r) => (store.onUpdate = r));
    const first = await store.load(...BOX);
    expect(first.ways).toHaveLength(0); // the saved copy, immediately
    await updated;
    expect(store.all).toHaveLength(1);
    expect((await cache.get('1299,21'))!.fetchedAt).toBeGreaterThan(old);
  });

  it('does not refresh a fresh saved copy', async () => {
    const cache = new MemoryTileCache();
    await cache.put('1299,21', { ways: [], fetchedAt: Date.now() - DAY });
    const f = vi.fn(async () => ok());
    await new PathStore({ fetchFn: f as unknown as typeof fetch, cache }).load(...BOX);
    await new Promise((r) => setTimeout(r, 10));
    expect(f).not.toHaveBeenCalled();
  });

  it('refresh() downloads again, replaces the data and says when it changed', async () => {
    const cache = new MemoryTileCache();
    await cache.put('1299,21', { ways: [], fetchedAt: Date.now() });
    const f = vi.fn(async () => ok());
    const store = new PathStore({ fetchFn: f as unknown as typeof fetch, cache });
    await store.load(...BOX);
    const onUpdate = vi.fn();
    store.onUpdate = onUpdate;
    expect(await store.refresh(...BOX)).toBe(1);
    expect(f).toHaveBeenCalledTimes(1);
    expect(store.all).toHaveLength(1);
    expect(onUpdate).toHaveBeenCalled();
    expect(store.oldestIn(...BOX)).toBeGreaterThan(Date.now() - 1000);
  });

  it('clearCache() forgets saved tiles', async () => {
    const cache = new MemoryTileCache();
    const store = new PathStore({ fetchFn: (async () => ok()) as unknown as typeof fetch, cache });
    await store.load(...BOX);
    await store.clearCache();
    expect(await store.cacheStats()).toEqual({ tiles: 0, oldest: null });
  });

  it('hands over each tile as soon as it arrives', async () => {
    const got: number[] = [];
    const store = new PathStore({ fetchFn: (async () => ok()) as unknown as typeof fetch });
    store.onTile = (ways) => got.push(ways.length);
    await store.load(51.955, 0.848, 51.972, 0.884); // 4 tiles
    expect(got).toEqual([1, 1, 1, 1]);
  });

  it('reports download progress', async () => {
    const seen: number[] = [];
    const store = new PathStore({ fetchFn: (async () => ok()) as unknown as typeof fetch });
    store.onProgress = (n) => seen.push(n);
    await store.load(51.955, 0.848, 51.972, 0.884); // 4 tiles
    expect(Math.max(...seen)).toBe(4);
    expect(seen.at(-1)).toBe(0);
  });
});
