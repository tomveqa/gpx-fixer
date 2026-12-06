import { describe, expect, it } from 'vitest';
import { parseGpx } from '../src/gpx/parse';
import { toGpx } from '../src/gpx/serialize';
import { routeFromPoints, reverseRoute } from '../src/model/route';
import { addWaypoint, importWaypoints, removeWaypoint, updateWaypoint, waypointsOf, waypointType, WAYPOINT_TYPES } from '../src/model/waypoints';

const line = [
  { lat: 52, lon: 0.87 },
  { lat: 52.01, lon: 0.87 },
];

describe('waypoints', () => {
  it('round-trip through GPX with their names and types', () => {
    const xml = toGpx('Walk', line, {
      waypoints: [{ lat: 52.005, lon: 0.871, name: 'The Anchor & Crown', sym: WAYPOINT_TYPES.food.sym, type: 'food' }],
    });
    expect(xml.indexOf('<wpt')).toBeLessThan(xml.indexOf('<trk>'));
    const g = parseGpx(xml);
    expect(g.points).toEqual(line);
    expect(g.waypoints).toEqual([{ lat: 52.005, lon: 0.871, name: 'The Anchor & Crown', sym: 'Restaurant', type: 'food' }]);
    expect(waypointType(g.waypoints[0].sym, g.waypoints[0].type)).toBe('food');
  });

  it('guesses a type from other apps’ symbols or the name', () => {
    expect(waypointType('Parking Area')).toBe('parking');
    expect(waypointType('', '', 'Nayland car park')).toBe('parking');
    expect(waypointType('', '', 'Anchor Inn')).toBe('food');
    expect(waypointType('', '', 'Kissing gate')).toBe('gate');
    expect(waypointType('Flag, Red', '', 'Church')).toBe('other');
  });

  it('are added, changed and removed without touching the route', () => {
    const r = routeFromPoints('t', line);
    const a = addWaypoint(r, { id: 'x', lat: 52.005, lon: 0.87, name: 'Stile', type: 'gate' });
    expect(waypointsOf(r)).toEqual([]);
    expect(a.segments).toBe(r.segments);
    const b = updateWaypoint(a, 'x', { name: 'Broken stile' });
    expect(waypointsOf(b)[0].name).toBe('Broken stile');
    expect(waypointsOf(reverseRoute(b))).toHaveLength(1);
    expect(waypointsOf(removeWaypoint(b, 'x'))).toEqual([]);
  });

  it('drops the unnamed start/finish markers OS Maps adds, keeps the rest', () => {
    const got = importWaypoints(
      [
        { lat: 52, lon: 0.87, name: '', sym: '', type: '' },
        { lat: 52.005, lon: 0.87, name: '', sym: '', type: '' },
        { lat: 52.01, lon: 0.87, name: 'Car park', sym: '', type: '' },
      ],
      line,
    );
    expect(got.map((w) => [w.name, w.type])).toEqual([
      ['Other', 'other'],
      ['Car park', 'parking'],
    ]);
  });

  it('a file of only waypoints is still read as the line', () => {
    const g = parseGpx(`<gpx><wpt lat="52" lon="0.87"/><wpt lat="52.01" lon="0.87"/></gpx>`);
    expect(g.source).toBe('waypoints');
    expect(g.waypoints).toEqual([]);
  });
});
