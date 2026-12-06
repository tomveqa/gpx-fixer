import { describe, expect, it, vi } from 'vitest';
import { classify, parseOverpass, PathStore, tilesFor } from '../src/paths/overpass';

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

  it('loads tiles once and snaps to the nearest path', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(sample)));
    const store = new PathStore(f as unknown as typeof fetch);
    await store.load(51.965, 0.865, 51.975, 0.875);
    await store.load(51.965, 0.865, 51.975, 0.875);
    expect(f).toHaveBeenCalledTimes(1);
    const hit = store.nearest({ lat: 51.9705, lon: 0.8702 }, 25);
    expect(hit?.way.id).toBe(1);
    expect(hit!.point.lon).toBeCloseTo(0.87, 6);
    expect(store.nearest({ lat: 51.9705, lon: 0.873 }, 25)).toBeNull();
  });

  it('skips a server that answers 200 with an HTML error page', async () => {
    let n = 0;
    const f = vi.fn(async () =>
      n++ === 0 ? new Response('<html>runtime error</html>') : new Response(JSON.stringify(sample)),
    );
    const store = new PathStore(f as unknown as typeof fetch, 1);
    expect(await store.load(51.965, 0.865, 51.975, 0.875)).toHaveLength(1);
  });

  it('gives up after trying every server', async () => {
    const f = vi.fn(async () => new Response('busy', { status: 504 }));
    const store = new PathStore(f as unknown as typeof fetch, 1);
    await expect(store.load(51.965, 0.865, 51.975, 0.875)).rejects.toThrow('504');
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('retries a busy server', async () => {
    let n = 0;
    const f = vi.fn(async () => (n++ === 0 ? new Response('busy', { status: 429 }) : new Response(JSON.stringify(sample))));
    const store = new PathStore(f as unknown as typeof fetch, 1);
    const added = await store.load(51.965, 0.865, 51.975, 0.875);
    expect(added).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
