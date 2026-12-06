import { describe, expect, it, vi } from 'vitest';
import { densify, type LatLng } from '../src/geo/geometry';
import { climb, ElevationService, naismith, samplePoints, walkingTime } from '../src/elevation/elevation';
import { MemoryKV } from '../src/storage/db';

const NORTH_100M = 100 / 111195;
const line: LatLng[] = [
  { lat: 52, lon: 0.87 },
  { lat: 52 + 10 * NORTH_100M, lon: 0.87 },
]; // 1 km

describe('samplePoints', () => {
  it('puts a point every 25 m, ends included', () => {
    const { points, d } = samplePoints(line);
    expect(points).toHaveLength(41);
    expect(d[1]).toBeCloseTo(25, 6);
    expect(d.at(-1)).toBeCloseTo(1000, 0);
  });
});

describe('climb and walking time', () => {
  it('counts real climbs, not terrain noise', () => {
    expect(climb([10, 11, 10, 12, 11, 10])).toEqual({ ascent: 0, descent: 0 });
    expect(climb([10, 20, 15, 40, 30])).toEqual({ ascent: 35, descent: 15 });
  });

  it('uses Naismith’s rule', () => {
    expect(naismith(10_000, 0)).toBe(120);
    expect(naismith(10_000, 300)).toBe(150);
    expect(walkingTime(150)).toBe('≈ 2 h 30 min');
    expect(walkingTime(120)).toBe('≈ 2 h');
    expect(walkingTime(42)).toBe('≈ 40 min');
  });
});

describe('ElevationService', () => {
  const server = () =>
    vi.fn(async (url: string) => {
      const lats = new URL(url).searchParams.get('latitude')!.split(',');
      // Height rises 1 m every ~11 m north.
      return new Response(JSON.stringify({ elevation: lats.map((l) => Math.round((Number(l) - 52) * 10000)) }));
    });

  it('builds a profile in batches of 100 and saves the heights', async () => {
    const f = server();
    const cache = new MemoryKV<number>();
    const long = densify([line[0], { lat: 52 + 30 * NORTH_100M, lon: 0.87 }], 50); // 3 km
    const p = await new ElevationService(cache, f as unknown as typeof fetch).profile(long);
    expect(p.ele).toHaveLength(121);
    expect(f).toHaveBeenCalledTimes(2);
    expect(p.ascent).toBeGreaterThan(250);
    expect(p.descent).toBe(0);
    // A second visit uses the saved heights.
    const g = server();
    await new ElevationService(cache, g as unknown as typeof fetch).profile(long);
    expect(g).not.toHaveBeenCalled();
  });

  it('reports a server problem clearly', async () => {
    const f = vi.fn(async () => new Response('busy', { status: 429 }));
    await expect(new ElevationService(new MemoryKV(), f as unknown as typeof fetch).profile(line)).rejects.toThrow(/429/);
  });
});
