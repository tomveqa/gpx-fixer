import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { FIXTURE, mockServers } from './helpers';

const SHORT = {
  name: 'Short loop.gpx',
  mimeType: 'application/gpx+xml',
  buffer: Buffer.from(`<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Short loop</name><trkseg>
<trkpt lat="51.9700" lon="0.8700"/><trkpt lat="51.9710" lon="0.8720"/><trkpt lat="51.9720" lon="0.8700"/></trkseg></trk></gpx>`),
};
const NAYLAND = { name: 'Nayland 19.gpx', mimeType: 'application/gpx+xml', buffer: readFileSync(FIXTURE) };

test('My routes: import several, switch, survives a reload, delete', async ({ page }) => {
  await mockServers(page);
  await page.goto('/');
  await page.setInputFiles('#open-input', [NAYLAND, SHORT]);
  await expect(page.locator('#route-name')).toHaveValue('Nayland 19');

  await page.click('#library-btn');
  const items = page.locator('#lib-list .lib-item');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toHaveClass(/current/);
  await expect(items.first()).toContainText('59 straight');

  // Switch to the other route; edit it so it differs from the file.
  await items.nth(1).locator('.lib-open').click();
  await expect(page.locator('#library')).not.toHaveJSProperty('open', true);
  await expect(page.locator('#route-name')).toHaveValue('Short loop');
  await page.fill('#route-name', 'Short loop, changed');
  await page.press('#route-name', 'Enter');

  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.locator('#route-name')).toHaveValue('Short loop, changed');
  await page.click('#library-btn');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#lib-list')).toContainText('Nayland 19');
  await expect(page.locator('#lib-list .current')).toContainText('Short loop, changed');

  // Back to Nayland, then delete it.
  await items.filter({ hasText: 'Nayland 19' }).locator('.lib-open').click();
  await expect(page.locator('#route-name')).toHaveValue('Nayland 19');
  await page.click('#library-btn');
  page.once('dialog', (d) => d.accept());
  await items.filter({ hasText: 'Nayland 19' }).getByRole('button', { name: 'Delete' }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('Short loop, changed');
  await page.click('#lib-close');
  await expect(page.locator('#route-name')).toHaveValue('');
});
