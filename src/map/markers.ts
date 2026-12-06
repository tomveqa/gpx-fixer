import L from 'leaflet';
import { lineLength, pointsAlong, type LatLng } from '../geo/geometry';
import type { Units } from '../ui/dom';

export const ARROW_EVERY_M = 400;
const UNIT_M: Record<Units, number> = { mi: 1609.344, km: 1000 };

/** Mile (or km) markers along the route, and arrows showing which way it goes. */
export class RouteMarkers {
  readonly distance = L.layerGroup();
  readonly arrows = L.layerGroup();

  render(line: readonly LatLng[], units: Units): void {
    this.distance.clearLayers();
    this.arrows.clearLayers();
    if (line.length < 2) return;
    const unit = UNIT_M[units];
    for (const m of pointsAlong(line, unit)) {
      L.marker([m.point.lat, m.point.lon], {
        icon: L.divIcon({ className: 'dist-mark', html: `<b>${Math.round(m.d / unit)}</b>`, iconSize: [24, 24] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 800, // above the route's points (it can't be clicked, so drags still reach them)
      }).addTo(this.distance);
    }
    // Arrows halfway between, so they don't sit on the distance markers.
    const total = lineLength(line);
    for (const a of pointsAlong(line, ARROW_EVERY_M, ARROW_EVERY_M / 2)) {
      if (total - a.d < ARROW_EVERY_M / 4) break;
      if (Math.abs(((a.d + unit / 2) % unit) - unit / 2) < 60) continue; // too close to a distance marker
      L.marker([a.point.lat, a.point.lon], {
        icon: L.divIcon({
          className: 'dir-arrow',
          html: `<i style="transform: rotate(${a.bearing.toFixed(0)}deg)"></i>`,
          iconSize: [18, 18],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: -300,
      }).addTo(this.arrows);
    }
  }
}
