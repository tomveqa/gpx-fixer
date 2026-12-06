import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { FIXTURE, mockServers, openNayland, statuses, waitForSnapping } from './helpers';

test('open → snap all → export a denser GPX', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await expect(page.locator('#stats')).toContainText('0 of 59');

  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  expect(await statuses(page)).toEqual({ ok: 59 });
  await expect(page.locator('#stats')).toContainText('59 of 59');

  const download = page.waitForEvent('download');
  await page.click('#export-btn');
  await page.getByRole('menuitem', { name: /Track only/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Nayland 19 (fixed).gpx');
  const xml = readFileSync(await file.path(), 'utf8');
  const pts = xml.match(/<trkpt /g)!.length;
  expect(pts).toBeGreaterThan(150); // 60 originally
  expect(xml).toContain('<name>Nayland 19</name>');
});

test('routing failures are listed and can be retried', async ({ page }) => {
  await mockServers(page, { failEvery: 10 });
  await openNayland(page);
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  const s = await statuses(page);
  expect(s.failed).toBeGreaterThan(0);
  await expect(page.locator('#review li.item.failed').first()).toContainText('target island detected');
  await page.locator('#review li.item.failed').first().getByRole('button', { name: 'Try again' }).click();
  await waitForSnapping(page);
  expect((await statuses(page)).failed ?? 0).toBeLessThan(s.failed);
});

test('drag a point, undo, cut out a section', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  const anchors = page.locator('.leaflet-marker-icon.anchor');
  await expect(anchors).toHaveCount(60);

  // Drag point 10 a little
  const box = (await anchors.nth(10).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 30, { steps: 5 });
  await page.mouse.up();
  const moved = await page.evaluate(() => (window as any).__gpxFixer.store.route.anchors[10]);
  expect(moved.lat).not.toBeCloseTo(51.967397, 5);
  await waitForSnapping(page);

  await page.click('#undo-btn');
  const back = await page.evaluate(() => (window as any).__gpxFixer.store.route.anchors[10]);
  expect(back.lat).toBeCloseTo(51.967397, 6);

  // Select section from point 20 to point 25 and cut it out
  await page.getByRole('button', { name: 'Select section' }).click();
  await anchors.nth(20).click();
  await anchors.nth(25).click();
  await expect(page.locator('#range-text')).toContainText('5 sections selected');
  await page.getByRole('button', { name: 'Cut out section' }).click();
  await expect(anchors).toHaveCount(56);
});

test('click the line to add a point', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  // Midpoint of section 1 (between the first two points)
  const a = (await page.locator('.leaflet-marker-icon.anchor').nth(1).boundingBox())!;
  const b = (await page.locator('.leaflet-marker-icon.anchor').nth(2).boundingBox())!;
  await page.mouse.click((a.x + b.x) / 2 + a.width / 2, (a.y + b.y) / 2 + a.height / 2);
  await page.getByRole('button', { name: 'Add a point here' }).click();
  await expect(page.locator('.leaflet-marker-icon.anchor')).toHaveCount(61);
});

test('reload keeps your work', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  await page.waitForTimeout(800); // autosave debounce
  await page.reload();
  await expect(page.locator('#route-name')).toHaveValue('Nayland 19');
  await expect(page.locator('#stats')).toContainText('59 of 59');
});

test('copy a section from a GPS recording', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  // A fake dense recording: the route with points every ~10 m, nudged a few metres east.
  const pts = [...readFileSync(FIXTURE, 'utf8').matchAll(/<trkpt lat="([\d.]+)" lon="([\d.]+)"/g)].map((m) => [
    +m[1],
    +m[2],
  ]);
  const dense: number[][] = [];
  for (let i = 1; i < pts.length; i++) {
    for (let k = 0; k < 10; k++) {
      const t = k / 10;
      dense.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t + 0.00005]);
    }
  }
  const gpx = `<gpx><trk><name>Strava walk</name><trkseg>${dense
    .map(([lat, lon]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`)
    .join('')}</trkseg></trk></gpx>`;
  await page.setInputFiles('#recording-input', { name: 'strava.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx) });
  await expect(page.locator('#stats')).toContainText('Average gap to recording');

  await page.getByRole('button', { name: 'Select section' }).click();
  const anchors = page.locator('.leaflet-marker-icon.anchor');
  await anchors.nth(3).click();
  await anchors.nth(8).click();
  await page.getByRole('button', { name: 'Use my recording' }).click();
  await expect(anchors).toHaveCount(56);
  const seg = await page.evaluate(() => (window as any).__gpxFixer.store.route.segments[3]);
  expect(seg.mode).toBe('recording');
  expect(seg.geometry.length).toBeGreaterThan(40);
});

test('route draws above footpaths and shows how much is on rights of way', async ({ page }) => {
  await mockServers(page, { footpath: true });
  await openNayland(page);
  const z = await page.evaluate(() => {
    const m = (window as any).__gpxFixer.map;
    return ['pathsPane', 'edgePane', 'routePane', 'markerPane'].map((p) => Number(getComputedStyle(m.getPane(p)).zIndex));
  });
  expect(z).toEqual([...z].sort((a, b) => a - b));
  await expect(page.locator('#stats')).toContainText('On public rights of way', { timeout: 15000 });
  const pct = Number((await page.locator('#stats dd.prow').innerText()).replace('%', ''));
  expect(pct).toBeGreaterThan(20);
  expect(pct).toBeLessThan(60);
  await expect(page.locator('#stats .breakdown')).toContainText('Footpath');
});

test('footpaths are saved and reused after a reload, and can be updated', async ({ page }) => {
  const calls = { n: 0 };
  await mockServers(page, { footpath: true, overpassCalls: calls });
  await openNayland(page);
  await page.waitForFunction(() => (window as any).__gpxFixer.paths.all.length > 0);
  await expect(page.locator('#paths-info')).toContainText('Footpaths downloaded');
  const firstCalls = calls.n;
  expect(firstCalls).toBeGreaterThan(0);

  // Footpath servers now down: saved copy must still load.
  await page.route('https://overpass-api.de/**', (route) => route.abort());
  await page.reload();
  await page.waitForFunction(() => (window as any).__gpxFixer.paths.all.length > 0);
  await expect(page.locator('#stats')).toContainText('On public rights of way', { timeout: 15000 });

  // "Update footpaths here" downloads again.
  await page.unroute('https://overpass-api.de/**');
  await mockServers(page, { footpath: true, overpassCalls: calls });
  const before = calls.n;
  await page.getByRole('button', { name: 'Update footpaths here' }).click();
  await expect(page.locator('#toast')).toContainText('Footpaths updated');
  expect(calls.n).toBeGreaterThan(before);

  // Settings shows the saved areas and can clear them.
  await page.click('#settings-btn');
  await expect(page.locator('#paths-saved')).toContainText('saved on this device');
  page.once('dialog', (d) => d.accept());
  await page.click('#paths-clear');
  await expect(page.locator('#paths-saved')).toContainText('No footpaths saved');
});
