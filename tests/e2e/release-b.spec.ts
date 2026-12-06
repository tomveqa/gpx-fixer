import { expect, test } from '@playwright/test';
import { mockServers, openNayland, waitForSnapping } from './helpers';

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
