import type { LatLng } from '../geo/geometry';

function esc(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

const coords = (p: LatLng) => `lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"`;
const ele = (p: LatLng) => (p.ele !== undefined ? `<ele>${p.ele.toFixed(1)}</ele>` : '');

export interface GpxWaypoint extends LatLng {
  name: string;
  sym?: string;
  type?: string;
}

export interface GpxExtras {
  waypoints?: readonly GpxWaypoint[];
}

/** GPX 1.1 with a single track segment — the format AllTrails and most apps import best. */
export function toGpx(name: string, points: readonly LatLng[], extras: GpxExtras = {}): string {
  const trkpts = points.map((p) => `      <trkpt ${coords(p)}>${ele(p)}</trkpt>`).join('\n');
  // GPX 1.1 order: metadata, wpt, trk. No <rte>: AllTrails joins route points onto the track.
  const wpt = (extras.waypoints ?? [])
    .map(
      (w) =>
        `  <wpt ${coords(w)}>${ele(w)}<name>${esc(w.name)}</name>${w.sym ? `<sym>${esc(w.sym)}</sym>` : ''}${w.type ? `<type>${esc(w.type)}</type>` : ''}</wpt>
`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="GPX Fixer" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name></metadata>
${wpt}  <trk>
    <name>${esc(name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}
