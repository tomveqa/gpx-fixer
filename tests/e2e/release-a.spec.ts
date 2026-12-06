import { expect, test } from '@playwright/test';
import { mockServers, openNayland } from './helpers';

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
