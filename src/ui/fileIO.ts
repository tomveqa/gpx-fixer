import type { LatLng } from '../geo/geometry';
import { toGpx, type GpxExtras } from '../gpx/serialize';

export function readFile(file: File): Promise<string> {
  return file.text();
}

export function baseName(fileName: string): string {
  return fileName.replace(/\.gpx$/i, '').trim();
}

function safeFileName(name: string): string {
  return (name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'route').slice(0, 100);
}

/** Only keep elevation if every point has one (mixed data confuses some apps). */
export function exportPoints(points: LatLng[]): LatLng[] {
  const allEle = points.every((p) => p.ele !== undefined);
  return allEle ? points : points.map(({ lat, lon }) => ({ lat, lon }));
}

/** "Nayland 19 (fixed).gpx" */
export function fixedFileName(name: string): string {
  return `${safeFileName(name)} (fixed).gpx`;
}

/** The GPX text that gets exported. */
export function gpxText(name: string, points: LatLng[], extras: GpxExtras = {}): string {
  return toGpx(name, exportPoints(points), {
    ...extras,
    routePoints: extras.routePoints && exportPoints([...extras.routePoints]),
  });
}

/**
 * Saves the route as GPX. On phones the share sheet is used (save to Files/iCloud, or open in
 * AllTrails); on desktop it downloads.
 */
export async function exportGpx(
  name: string,
  points: LatLng[],
  extras: GpxExtras = {},
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const xml = gpxText(name, points, extras);
  const fileName = fixedFileName(name);
  const file = new File([xml], fileName, { type: 'application/gpx+xml' });
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
      // fall through to download
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}
