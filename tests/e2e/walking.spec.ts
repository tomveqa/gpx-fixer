import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { anchorCount, mockServers } from './helpers';

const START = { latitude: 51.9699, longitude: 0.8724, accuracy: 8 };
const NORTH_20M = 20 / 111195;

test.use({ geolocation: START, permissions: ['geolocation'] });

async function freshPage(page: Page) {
  await mockServers(page);
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
}

/** Walks north in 20 m steps. */
async function walk(page: Page, context: BrowserContext, steps: number, from = 0) {
  for (let i = from + 1; i <= from + steps; i++) {
    await context.setGeolocation({ ...START, latitude: START.latitude + i * NORTH_20M });
    await page.waitForTimeout(120);
  }
}

test('show my location and follow it', async ({ page }) => {
  await freshPage(page);
  await page.click('#locate-btn');
  await expect(page.locator('.me')).toHaveCount(1);
  await expect(page.locator('#locate-btn')).toHaveAttribute('data-state', 'follow');
  const centre = await page.evaluate(() => (window as any).__gpxFixer.map.getCenter());
  expect(centre.lat).toBeCloseTo(START.latitude, 3);
  // Panning by hand stops following; pressing again follows again; then off.
  const map = (await page.locator('#map').boundingBox())!;
  // (away from the welcome card in the middle)
  await page.mouse.move(map.x + map.width - 250, map.y + 150);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width - 130, map.y + 210, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#locate-btn')).toHaveAttribute('data-state', 'on');
  await page.click('#locate-btn');
  await expect(page.locator('#locate-btn')).toHaveAttribute('data-state', 'follow');
  await page.click('#locate-btn');
  await expect(page.locator('#locate-btn')).toHaveAttribute('data-state', 'off');
  await expect(page.locator('.me')).toHaveCount(0);
});

test('add my position while drawing', async ({ page }) => {
  await freshPage(page);
  await page.click('#empty-draw');
  await expect(page.locator('#add-here')).toBeHidden();
  await page.click('#locate-btn');
  await page.click('#add-here');
  expect(await anchorCount(page)).toBe(1);
});

test('record a walk and keep it as walked', async ({ page, context }) => {
  await freshPage(page);
  await page.click('#record-btn');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.locator('#recbar')).toBeVisible();
  await walk(page, context, 15); // 300 m
  await expect(page.locator('#rec-dist')).toContainText(/ft|mi/);

  await page.click('#rec-finish');
  await expect(page.locator('#choice')).toContainText('Finish the walk');
  await page.getByRole('button', { name: 'Keep as walked' }).click();
  await expect(page.locator('#recbar')).toBeHidden();
  await expect(page.locator('#route-name')).toHaveValue(/^Walk /);
  const r = await page.evaluate(() => (window as any).__gpxFixer.store.route);
  expect(r.segments.every((s: any) => s.mode === 'recording')).toBe(true);
  expect(r.anchors.length).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => localStorage.getItem('gpxfixer.walk'))).toBeNull();
});

test('a walk survives a reload and can carry on', async ({ page, context }) => {
  await freshPage(page);
  await page.click('#record-btn');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await walk(page, context, 8);
  await page.click('#rec-pause'); // saves straight away
  await page.reload();
  await expect(page.locator('#choice')).toContainText('Carry on recording?');
  await page.getByRole('button', { name: 'Carry on recording' }).click();
  await walk(page, context, 6, 8);
  await page.click('#rec-finish');
  await page.getByRole('button', { name: 'Make it follow the mapped paths' }).click();
  await expect(page.locator('#recbar')).toBeHidden();
  // The walk is snapped to the (mocked) paths, and shown in purple to compare.
  await page.waitForFunction(() => !(window as any).__gpxFixer.store.route.segments.some((s: any) => s.status === 'pending'));
  const r = await page.evaluate(() => {
    const st = (window as any).__gpxFixer.store;
    return { modes: st.route.segments.map((s: any) => s.mode), walked: st.reference.points.length };
  });
  expect(r.modes.every((m: string) => m === 'snapped')).toBe(true);
  expect(r.walked).toBeGreaterThanOrEqual(14);
});
