import { expect, test } from '@playwright/test';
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

test('optimise points: fewer points, exactly the same line, undo brings them back', async ({ page }) => {
  test.setTimeout(120_000);
  await mockServers(page);
  await openNayland(page);
  await expect(page.locator('#optimise-btn')).toBeDisabled();
  await expect(page.locator('#optimise-note')).toContainText('Snap the route to paths first');
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  const trk = (xml: string) => xml.slice(xml.indexOf('<trk>'));
  const before = trk(await exportXml(page));

  await page.click('#optimise-btn');
  await expect(page.locator('#opt-text')).toContainText('Checking your route');
  await expect(page.locator('#opt-apply')).toBeVisible({ timeout: 90_000 });
  const m = /(\d+) → (\d+) points/.exec(await page.locator('#opt-text').innerText())!;
  const [from, to] = [Number(m[1]), Number(m[2])];
  expect(from).toBe(60);
  expect(to).toBeLessThan(60);
  await expect(page.locator('.proposed')).toHaveCount(to - 2);

  await page.click('#opt-apply');
  expect(await anchorCount(page)).toBe(to);
  await expect(page.locator('.proposed')).toHaveCount(0);
  expect(trk(await exportXml(page))).toBe(before);

  const withRoute = await exportXml(page, /Track \+ route points/);
  expect(withRoute.match(/<rtept /g)).toHaveLength(to);

  await page.click('#undo-btn');
  expect(await anchorCount(page)).toBe(60);
});

test('optimising stops if the route is edited', async ({ page }) => {
  await mockServers(page);
  await openNayland(page);
  await page.click('#snap-all-btn');
  await waitForSnapping(page);
  await page.click('#optimise-btn');
  await expect(page.locator('#optbar')).toBeVisible();
  await page.click('#undo-btn');
  await expect(page.locator('#optbar')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Optimising stopped');
});
