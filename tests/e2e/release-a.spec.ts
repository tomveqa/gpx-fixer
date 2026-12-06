import { expect, test, type Page } from '@playwright/test';
import { anchorCount, exportXml, mockServers, openNayland, waitForSnapping } from './helpers';

test('the route card and its sections fold away and stay that way after a reload', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await page.locator('details[data-sec=key] > summary').click();
  await expect(page.locator('.key')).toBeHidden();
  await page.click('#card-toggle');
  await expect(page.locator('#card-body')).toBeHidden();
  await expect(page.locator('#card-summary')).toContainText('mi');

  await page.reload();
  await expect(page.locator('#card-body')).toBeHidden();
  await page.click('#card-toggle');
  await expect(page.locator('#stats')).toBeVisible();
  await expect(page.locator('.key')).toBeHidden();
});

test('tapping the distance switches between miles and km', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  const big = page.locator('#stats dd.big');
  await expect(big).toHaveText(/mi$/);
  await big.click();
  await expect(big).toHaveText(/km$/);
  await expect(page.locator('.leaflet-control-scale-line')).toHaveText(/m$/);
  await page.reload();
  await expect(page.locator('#stats dd.big')).toHaveText(/km$/);
});

const trkpts = (xml: string) => xml.match(/<trkpt /g)?.length ?? 0;
const counts = async (page: Page) => {
  const m = /(\d+) → (\d+) points/.exec(await page.locator('#opt-text').innerText())!;
  return [Number(m[1]), Number(m[2])];
};

test('optimise points: the fewest points that stay on the path, undo brings them back', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await expect(page.locator('#optimise-btn')).toBeDisabled();
  await expect(page.locator('#optimise-note')).toContainText('Snap the route to paths first');
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  const before = await exportXml(page);
  expect(before).not.toContain('<rte>');

  // The fake router's paths wobble about 2 m off straight, so at 3 m only the 60 points are needed.
  await page.click('#optimise-btn');
  await expect(page.locator('#opt-apply')).toBeVisible();
  const [from, to] = await counts(page);
  expect(from).toBe(trkpts(before));
  expect(to).toBe(60);
  await expect(page.locator('#opt-text')).toContainText('within 3');

  await page.click('#opt-apply');
  await expect(page.locator('#optbar')).toBeHidden();
  expect(await anchorCount(page)).toBe(60);
  const after = await exportXml(page);
  expect(trkpts(after)).toBe(60);
  expect(after).not.toContain('<rte>');

  // Already optimised: nothing more to remove.
  await page.click('#optimise-btn');
  await expect(page.locator('#opt-text')).toContainText('already as few');
  await expect(page.locator('#opt-apply')).toBeHidden();
  await page.click('#opt-cancel');

  await page.click('#undo-btn');
  expect(trkpts(await exportXml(page))).toBe(from);
});

test('a tighter setting keeps more points; editing closes the preview', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  await page.click('#settings-btn');
  await page.selectOption('#set-thin', '1');
  await page.click('#settings button[value=save]');
  await page.click('#optimise-btn');
  await expect(page.locator('#opt-text')).toContainText('within 1');
  const [from, to] = await counts(page);
  expect(to).toBeGreaterThan(60);
  expect(to).toBeLessThan(from);
  await page.click('#undo-btn');
  await expect(page.locator('#optbar')).toBeHidden();
});
