import { haversine, type LatLng } from '../geo/geometry';
import type { ParsedWaypoint } from '../gpx/parse';
import type { Route } from './route';

export type WaypointType = 'parking' | 'food' | 'view' | 'gate' | 'toilets' | 'other';

export interface Waypoint extends LatLng {
  id: string;
  name: string;
  type: WaypointType;
}

export const WAYPOINT_TYPES: Record<WaypointType, { label: string; icon: string; sym: string }> = {
  parking: { label: 'Parking', icon: '🅿️', sym: 'Parking Area' },
  food: { label: 'Pub or café', icon: '🍺', sym: 'Restaurant' },
  view: { label: 'Viewpoint', icon: '👀', sym: 'Scenic Area' },
  gate: { label: 'Gate or stile', icon: '🚪', sym: 'Gate' },
  toilets: { label: 'Toilets', icon: '🚻', sym: 'Restroom' },
  other: { label: 'Other', icon: '📍', sym: 'Flag, Blue' },
};

/** Best guess at a waypoint's type from a GPX <sym>/<type>, or its name. */
export function waypointType(sym = '', type = '', name = ''): WaypointType {
  const s = `${sym} ${type}`.toLowerCase();
  for (const [t, v] of Object.entries(WAYPOINT_TYPES)) if (s.includes(v.sym.toLowerCase()) || s.includes(t)) return t as WaypointType;
  const n = `${s} ${name}`.toLowerCase();
  if (/\b(car ?park|parking)\b/.test(n)) return 'parking';
  if (/\b(pub|inn|caf[eé]|tea ?room|restaurant|bar)\b/.test(n)) return 'food';
  if (/\b(view|scenic|summit|lookout)\b/.test(n)) return 'view';
  if (/\b(gate|stile|kissing)\b/.test(n)) return 'gate';
  if (/\b(toilet|restroom|wc)\b/.test(n)) return 'toilets';
  return 'other';
}

/**
 * Waypoints from an opened file. Unnamed ones at the start or finish are dropped: apps like OS Maps
 * add those as start/finish markers, which the route already shows.
 */
export function importWaypoints(list: readonly ParsedWaypoint[], line: readonly LatLng[]): Waypoint[] {
  const ends = line.length ? [line[0], line[line.length - 1]] : [];
  return list
    .filter((w) => w.name || w.sym || w.type || !ends.some((e) => haversine(e, w) < 30))
    .map((w) => {
      const type = waypointType(w.sym, w.type, w.name);
      return { id: newWaypointId(), lat: w.lat, lon: w.lon, name: w.name || WAYPOINT_TYPES[type].label, type };
    });
}

let seq = 0;
export function newWaypointId(): string {
  return `w${Date.now().toString(36)}${(seq++).toString(36)}`;
}

export const waypointsOf = (r: Route): Waypoint[] => r.waypoints ?? [];

/** Waypoints as written to GPX, with a <sym> other apps understand. */
export function gpxWaypoints(r: Route): { lat: number; lon: number; name: string; sym: string; type: string }[] {
  return waypointsOf(r).map((w) => ({
    lat: w.lat,
    lon: w.lon,
    name: w.name || WAYPOINT_TYPES[w.type].label,
    sym: WAYPOINT_TYPES[w.type].sym,
    type: WAYPOINT_TYPES[w.type].label,
  }));
}

export function addWaypoint(r: Route, w: Waypoint): Route {
  return { ...r, waypoints: [...waypointsOf(r), w] };
}

export function updateWaypoint(r: Route, id: string, patch: Partial<Omit<Waypoint, 'id'>>): Route {
  return { ...r, waypoints: waypointsOf(r).map((w) => (w.id === id ? { ...w, ...patch } : w)) };
}

export function removeWaypoint(r: Route, id: string): Route {
  return { ...r, waypoints: waypointsOf(r).filter((w) => w.id !== id) };
}
