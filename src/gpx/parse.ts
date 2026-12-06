import type { LatLng } from '../geo/geometry';

export class GpxError extends Error {}

export interface ParsedGpx {
  name: string;
  /** The main line: all track segments joined; else the route; else the waypoints. */
  points: LatLng[];
  source: 'track' | 'route' | 'waypoints';
  /** Named waypoints, when the file also has a track or route. */
  waypoints: ParsedWaypoint[];
}

export interface ParsedWaypoint extends LatLng {
  name: string;
  sym: string;
  type: string;
}

function readPoint(el: Element): LatLng | null {
  const lat = parseFloat(el.getAttribute('lat') ?? '');
  const lon = parseFloat(el.getAttribute('lon') ?? '');
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const p: LatLng = { lat, lon };
  const eleEl = Array.from(el.children).find((c) => c.localName === 'ele');
  const ele = eleEl ? parseFloat(eleEl.textContent ?? '') : NaN;
  if (Number.isFinite(ele)) p.ele = ele;
  return p;
}

function byLocalName(root: Element | Document, name: string): Element[] {
  // getElementsByTagNameNS('*', …) copes with GPX 1.0, 1.1 and un-namespaced files alike.
  return Array.from(root.getElementsByTagNameNS('*', name));
}

function directChildText(el: Element | null | undefined, name: string): string {
  if (!el) return '';
  const c = Array.from(el.children).find((x) => x.localName === name);
  return c?.textContent?.trim() ?? '';
}

export function parseGpx(text: string, fallbackName = 'Route'): ParsedGpx {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new GpxError('This file is not valid GPX/XML.');
  }
  const root = doc.documentElement;
  if (!root || root.localName !== 'gpx') throw new GpxError('This file is not a GPX file.');

  const metadata = byLocalName(root, 'metadata')[0];
  const trk = byLocalName(root, 'trk')[0];
  const rte = byLocalName(root, 'rte')[0];
  const name =
    directChildText(metadata, 'name') ||
    directChildText(trk, 'name') ||
    directChildText(rte, 'name') ||
    fallbackName;

  const collect = (els: Element[]) => els.map(readPoint).filter((p): p is LatLng => p !== null);

  const wptEls = byLocalName(root, 'wpt');
  const waypoints = wptEls.flatMap((el): ParsedWaypoint[] => {
    const p = readPoint(el);
    if (!p) return [];
    return [{ lat: p.lat, lon: p.lon, name: directChildText(el, 'name'), sym: directChildText(el, 'sym'), type: directChildText(el, 'type') }];
  });
  const trkpts = collect(byLocalName(root, 'trkpt'));
  if (trkpts.length >= 2) return { name, points: trkpts, source: 'track', waypoints };
  const rtepts = collect(byLocalName(root, 'rtept'));
  if (rtepts.length >= 2) return { name, points: rtepts, source: 'route', waypoints };
  const wpts = collect(wptEls);
  if (wpts.length >= 2) return { name, points: wpts, source: 'waypoints', waypoints: [] };
  throw new GpxError('No track, route or waypoints found in this GPX file.');
}
