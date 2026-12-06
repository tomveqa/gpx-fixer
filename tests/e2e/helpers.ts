import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const FIXTURE = resolve('tests/fixtures/nayland-19.gpx');
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

/**
 * Fake routing server: returns a path with a small dog-leg between the two points, so
 * snapped sections have more points than the straight original but don't get flagged.
 */
/** A public footpath along the first 20 points of the Nayland route. */
export function footpathAlongNayland() {
  const pts = [...readFileSync(FIXTURE, 'utf8').matchAll(/<trkpt lat="([\d.]+)" lon="([\d.]+)"/g)].slice(0, 20);
  return {
    elements: [
      {
        type: 'way',
        id: 42,
        tags: { highway: 'footway', designation: 'public_footpath' },
        geometry: pts.map((m) => ({ lat: +m[1], lon: +m[2] })),
      },
    ],
  };
}

export async function mockServers(page: Page, opts: { failEvery?: number; footpath?: boolean; overpassCalls?: { n: number }; elevationCalls?: { n: number } } = {}) {
  let n = 0;
  await page.route('https://brouter.de/**', async (route) => {
    n++;
    if (opts.failEvery && n <= 59 && n % opts.failEvery === 0) {
      return route.fulfill({ status: 500, body: 'target island detected' });
    }
    const m = /lonlats=([-\d.]+),([-\d.]+)\|([-\d.]+),([-\d.]+)/.exec(decodeURIComponent(route.request().url()))!;
    const [lon1, lat1, lon2, lat2] = m.slice(1).map(Number);
    const coords = [
      [lon1, lat1],
      [lon1 + (lon2 - lon1) * 0.33 + 0.00003, lat1 + (lat2 - lat1) * 0.33],
      [lon1 + (lon2 - lon1) * 0.66 + 0.00003, lat1 + (lat2 - lat1) * 0.66],
      [lon2, lat2],
    ];
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ type: 'FeatureCollection', features: [{ geometry: { type: 'LineString', coordinates: coords } }] }),
    });
  });
  await page.route('https://overpass-api.de/**', (route) => {
    if (opts.overpassCalls) opts.overpassCalls.n++;
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(opts.footpath ? footpathAlongNayland() : { elements: [] }),
    });
  });
  // Elevation: a gentle hill, from the latitude.
  await page.route('https://api.open-meteo.com/**', (route) => {
    const lats = new URL(route.request().url()).searchParams.get('latitude')!.split(',').map(Number);
    if (opts.elevationCalls) opts.elevationCalls.n++;
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ elevation: lats.map((l) => 20 + Math.round(Math.sin((l - 51.96) * 600) * 15)) }),
    });
  });
  // Map tiles: a blank image, so tests don't load real tiles (slow, and unfair on free tile servers).
  await page.route(/tile\.openstreetmap\.org|tile\.opentopomap\.org|arcgisonline\.com|api\.os\.uk/, (route) =>
    route.fulfill({ contentType: 'image/png', body: BLANK_PNG }),
  );
  await page.route('https://overpass.kumi.systems/**', (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ elements: [] }) }),
  );
}

export async function openNayland(page: Page) {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.setInputFiles('#open-input', FIXTURE);
  await expect(page.locator('#route-name')).toHaveValue('Nayland 19');
  await page.waitForTimeout(600); // let the zoom-to-route animation finish
}

export const statuses = (page: Page) =>
  page.evaluate(() =>
    (window as any).__gpxFixer.store.route.segments.reduce(
      (a: Record<string, number>, s: { status: string }) => ((a[s.status] = (a[s.status] || 0) + 1), a),
      {},
    ),
  );

export const waitForSnapping = (page: Page) =>
  page.waitForFunction(() => !(window as any).__gpxFixer.store.route.segments.some((s: any) => s.status === 'pending'));

/** Exports the route and returns the GPX text. */
/** Exports (no GPX folder connected, so Export downloads straight away) and returns the file. */
export async function exportXml(page: Page): Promise<string> {
  const download = page.waitForEvent('download');
  await page.click('#export-btn');
  return readFileSync(await (await download).path(), 'utf8');
}

export const anchorCount = (page: Page) =>
  page.evaluate(() => (window as any).__gpxFixer.store.route.anchors.length as number);
