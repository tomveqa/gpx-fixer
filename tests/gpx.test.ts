import { fixture } from './fixtures';
import { describe, expect, it } from 'vitest';
import { GpxError, parseGpx } from '../src/gpx/parse';
import { toGpx } from '../src/gpx/serialize';

const nayland = fixture('nayland-19.gpx');

describe('parseGpx', () => {
  it('reads the Nayland OS Maps export', () => {
    const g = parseGpx(nayland);
    expect(g.name).toBe('Nayland 19');
    expect(g.source).toBe('track');
    expect(g.points).toHaveLength(60);
    expect(g.points[0]).toEqual({ lat: 51.969927, lon: 0.872422 });
  });

  it('falls back to route points, then waypoints', () => {
    const rte = `<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte><name>R</name>
      <rtept lat="1" lon="2"/><rtept lat="3" lon="4"><ele>10</ele></rtept></rte></gpx>`;
    const r = parseGpx(rte);
    expect(r.source).toBe('route');
    expect(r.name).toBe('R');
    expect(r.points[1]).toEqual({ lat: 3, lon: 4, ele: 10 });

    const wpt = `<gpx><wpt lat="1" lon="2"/><wpt lat="3" lon="4"/></gpx>`;
    expect(parseGpx(wpt, 'fallback').source).toBe('waypoints');
    expect(parseGpx(wpt, 'fallback').name).toBe('fallback');
  });

  it('handles GPX 1.0 namespace', () => {
    const g = parseGpx(`<gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/0"><trk><name>Old</name><trkseg>
      <trkpt lat="1" lon="1"/><trkpt lat="2" lon="2"/></trkseg></trk></gpx>`);
    expect(g.name).toBe('Old');
    expect(g.points).toHaveLength(2);
  });

  it('rejects junk with a clear error', () => {
    expect(() => parseGpx('not xml <')).toThrow(GpxError);
    expect(() => parseGpx('<kml></kml>')).toThrow(/not a GPX/);
    expect(() => parseGpx('<gpx></gpx>')).toThrow(/No track/);
  });
});

describe('toGpx', () => {
  it('round-trips through parseGpx', () => {
    const g = parseGpx(nayland);
    const out = parseGpx(toGpx('Nayland & "friends"', g.points));
    expect(out.name).toBe('Nayland & "friends"');
    expect(out.points).toEqual(g.points);
  });

  it('can add the points as a route, before the track', () => {
    const g = parseGpx(nayland);
    const xml = toGpx('N', g.points, { routePoints: [g.points[0], g.points[30], g.points[59]] });
    expect(xml.match(/<rtept /g)).toHaveLength(3);
    expect(xml.indexOf('<rte>')).toBeLessThan(xml.indexOf('<trk>'));
    // The track is still what gets read back.
    expect(parseGpx(xml).points).toEqual(g.points);
    expect(toGpx('N', g.points)).not.toContain('<rte>');
  });
});
