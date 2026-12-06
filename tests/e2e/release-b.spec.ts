import { expect, test } from '@playwright/test';
import { exportXml, mockServers, openNayland, waitForSnapping } from './helpers';

test('elevation profile, climb and walking time', async ({ page }) => {
  const calls = { n: 0 };
  await mockServers(page, { elevationCalls: calls });
  await openNayland(page);
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  await expect(page.locator('.elev-svg')).toBeVisible();
  await expect(page.locator('#elev-stats')).toContainText(/↗ \d+ ft up/);
  await expect(page.locator('#stats')).toContainText(/Walking time\s*≈ \d+ h/);

  // Reading the chart marks the spot on the map.
  const b = (await page.locator('.elev-svg').boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator('.elev-read')).toContainText(/mi · \d+ ft/);
  await expect(page.locator('.elev-here')).toHaveCount(1);

  // Heights are saved: a reload doesn't ask the server again.
  await page.waitForTimeout(2000); // let the last heights finish saving
  const before = calls.n;
  await page.reload();
  await expect(page.locator('.elev-svg')).toBeVisible();
  expect(calls.n).toBe(before);
});

test('mile markers and direction arrows, switchable and remembered', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await expect(page.locator('.dist-mark')).toHaveCount(5); // 5.12 mi
  expect(await page.locator('.dir-arrow').count()).toBeGreaterThan(10);
  await page.locator('#stats dd.big').click(); // switch to km
  await expect(page.locator('.dist-mark')).toHaveCount(8); // 8.23 km
  // Turn the markers off in the layers menu; it stays off after a reload.
  await page.locator('.leaflet-control-layers').hover();
  await page.getByLabel('Distance markers').uncheck();
  await expect(page.locator('.dist-mark')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.dir-arrow').first()).toBeAttached();
  await expect(page.locator('.dist-mark')).toHaveCount(0);
});

test('add a named waypoint, see it listed, export it, undo it', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  const map = (await page.locator('#map').boundingBox())!;
  await page.mouse.click(map.x + map.width * 0.7, map.y + map.height * 0.3, { button: 'right' });
  await page.getByRole('button', { name: 'Add a waypoint here' }).click();
  await page.fill('#wpt-name', 'The Anchor Inn');
  await page.getByText('Pub or café').click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.wpt')).toHaveCount(1);
  await expect(page.locator('#wpt-list')).toContainText('The Anchor Inn');
  await expect(page.locator('#wpt-list')).toContainText(/mi$/);

  const xml = await exportXml(page);
  expect(xml).toMatch(/<wpt [^>]+><name>The Anchor Inn<\/name><sym>Restaurant<\/sym>/);

  // Tap it to rename.
  await page.locator('.wpt').click();
  await page.fill('#wpt-name', 'Anchor Inn (closed Mon)');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#wpt-list')).toContainText('closed Mon');

  await page.click('#undo-btn');
  await page.click('#undo-btn');
  await expect(page.locator('.wpt')).toHaveCount(0);
  await expect(page.locator('#wpt-sec')).toBeHidden();
});

test('waypoints in an opened GPX file are kept', async ({ page }) => {
  await mockServers(page);
  await page.goto('/');
  const gpx = `<gpx><wpt lat="51.968" lon="0.873"><name>Nayland car park</name></wpt>
    <trk><trkseg><trkpt lat="51.9699" lon="0.8724"/><trkpt lat="51.9650" lon="0.8700"/></trkseg></trk></gpx>`;
  await page.setInputFiles('#open-input', { name: 'w.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx) });
  await expect(page.locator('#wpt-list')).toContainText('Nayland car park');
  await expect(page.locator('#wpt-list')).toContainText('🅿');
});
