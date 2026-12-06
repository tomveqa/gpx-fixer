import L from 'leaflet';
import type { PathKind, PathWay } from '../paths/overpass';

export function baseLayers(osKey: string): Record<string, L.TileLayer> {
  const layers: Record<string, L.TileLayer> = {
    'Street map': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    'Topo map': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      maxZoom: 17,
      attribution:
        'Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    }),
    Satellite: L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' },
    ),
  };
  if (osKey) {
    layers['OS map'] = L.tileLayer(
      `https://api.os.uk/maps/raster/v1/zxy/Outdoor_3857/{z}/{x}/{y}.png?key=${encodeURIComponent(osKey)}`,
      { maxZoom: 20, minZoom: 7, attribution: 'Contains OS data &copy; Crown copyright and database rights' },
    );
  }
  return layers;
}

/** UK waymark colours: yellow footpath, blue bridleway, red byway. */
export const PATH_STYLE: Record<Exclude<PathKind, 'road'>, { color: string; dash?: string; label: string }> = {
  footpath: { color: '#f2c200', label: 'Public footpath' },
  bridleway: { color: '#1f63c6', label: 'Bridleway' },
  byway: { color: '#c0322b', label: 'Byway' },
  path: { color: '#7a8a80', dash: '4 4', label: 'Other path' },
  track: { color: '#a9814f', dash: '8 4', label: 'Track' },
};

export const PATH_MIN_ZOOM = 14;

/** Map panes, bottom to top: tiles (200) → footpaths → right-of-way edging → route → points (600). */
export const PATHS_PANE = 'pathsPane';
export const EDGE_PANE = 'edgePane';
export const ROUTE_PANE = 'routePane';
/** Optimise-points preview dots: above the route line, below the points. */
export const THIN_PANE = 'thinPane';

export function createPanes(map: L.Map): void {
  map.createPane(PATHS_PANE).style.zIndex = '350';
  map.createPane(EDGE_PANE).style.zIndex = '440';
  map.createPane(ROUTE_PANE).style.zIndex = '450';
  map.createPane(THIN_PANE).style.zIndex = '460';
  map.getPane(THIN_PANE)!.style.pointerEvents = 'none';
  map.getPane(PATHS_PANE)!.style.pointerEvents = 'none';
  map.getPane(EDGE_PANE)!.style.pointerEvents = 'none';
}

/** Footpath overlay drawn from OpenStreetMap (the same data the snapping uses), under the route. */
export class PathOverlay {
  readonly group = L.layerGroup();
  private renderer = L.canvas({ padding: 0.5, pane: PATHS_PANE });
  private drawn = new Set<number>();

  add(ways: PathWay[]): void {
    for (const w of ways) {
      if (w.kind === 'road' || this.drawn.has(w.id)) continue;
      this.drawn.add(w.id);
      const st = PATH_STYLE[w.kind];
      const ll = w.coords.map((c) => [c.lat, c.lon] as L.LatLngTuple);
      // dark casing under the colour so yellow reads on light maps
      L.polyline(ll, {
        renderer: this.renderer,
        pane: PATHS_PANE,
        color: '#1d2a22',
        weight: 5,
        opacity: 0.45,
        interactive: false,
      }).addTo(this.group);
      L.polyline(ll, {
        renderer: this.renderer,
        pane: PATHS_PANE,
        color: st.color,
        weight: 3,
        opacity: 0.95,
        dashArray: st.dash,
        interactive: false,
      }).addTo(this.group);
    }
  }

  /** Clears and redraws everything (after footpath data was refreshed). */
  reset(ways: PathWay[]): void {
    this.group.clearLayers();
    this.drawn.clear();
    this.add(ways);
  }
}
