import L from 'leaflet';
import type { LatLng } from '../geo/geometry';
import type { Fix } from '../location/locator';
import { EDGE_PANE, ROUTE_PANE } from './layers';
import { COLORS } from './routeLayer';

const ll = (p: LatLng): L.LatLngTuple => [p.lat, p.lon];

/** The blue "you are here" dot, its accuracy circle, and the line of a walk being recorded. */
export class LocationLayer {
  private dot: L.Marker | null = null;
  private circle: L.Circle | null = null;
  private walk: L.Polyline | null = null;
  private under = L.canvas({ pane: EDGE_PANE });
  private over = L.canvas({ pane: ROUTE_PANE });

  constructor(private readonly map: L.Map) {}

  show(f: Fix): void {
    if (!this.dot) {
      this.circle = L.circle(ll(f), {
        radius: f.accuracy,
        renderer: this.under,
        color: '#2a7de1',
        weight: 1,
        opacity: 0.5,
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(this.map);
      this.dot = L.marker(ll(f), {
        icon: L.divIcon({ className: 'me', html: '<i></i>', iconSize: [22, 22] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 500,
      }).addTo(this.map);
    }
    this.dot.setLatLng(ll(f));
    this.circle!.setLatLng(ll(f)).setRadius(f.accuracy);
  }

  hide(): void {
    this.dot?.remove();
    this.circle?.remove();
    this.dot = this.circle = null;
  }

  setWalk(points: readonly LatLng[] | null): void {
    if (!points) {
      this.walk?.remove();
      this.walk = null;
      return;
    }
    if (!this.walk) {
      this.walk = L.polyline([], {
        renderer: this.over,
        color: COLORS.recording,
        weight: 5,
        opacity: 0.95,
        interactive: false,
      }).addTo(this.map);
    }
    this.walk.setLatLngs(points.map(ll));
  }
}
