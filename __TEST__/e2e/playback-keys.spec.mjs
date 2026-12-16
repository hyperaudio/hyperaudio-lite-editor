// #909 — keys to skip back, play or pause, and skip forward while editing:
// Ctrl+J, Ctrl+K and Ctrl+L on a Mac, Alt elsewhere, by how far Settings ▸
// Playback says (5 seconds unless changed).
import { test, expect } from '@playwright/test';

async function load(page, platform) {
  await page.addInitScript((p) => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => p, configurable: true });
  }, platform);
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.waitForFunction(() => document.getElementById('hyperplayer').readyState >= 1);
}
const at = (page) => page.evaluate(() => document.getElementById('hyperplayer').currentTime);
const seek = (page, t) => page.evaluate((x) => { document.getElementById('hyperplayer').currentTime = x; }, t);

test('on a Mac, Ctrl+J and Ctrl+L skip 5 seconds, from inside the transcript', async ({ page }) => {
  await load(page, 'MacIntel');
  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(3).click();
  await seek(page, 20);
  const text = await page.locator('#hypertranscript').textContent();
  await page.keyboard.press('Control+l');
  expect(await at(page)).toBeCloseTo(25, 1);
  await page.keyboard.press('Control+j');
  await page.keyboard.press('Control+j');
  expect(await at(page)).toBeCloseTo(15, 1);
  // nothing was typed into the transcript
  expect(await page.locator('#hypertranscript').textContent()).toBe(text);
  // and never past the start
  await seek(page, 2);
  await page.keyboard.press('Control+j');
  expect(await at(page)).toBe(0);
});

test('Ctrl+K plays and pauses', async ({ page }) => {
  await load(page, 'MacIntel');
  await page.evaluate(() => { document.getElementById('hyperplayer').muted = true; });
  await page.keyboard.press('Control+k');
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').paused)).toBe(false);
  await page.keyboard.press('Control+k');
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').paused)).toBe(true);
});

test('on Windows and Linux it is Alt, not Ctrl', async ({ page }) => {
  await load(page, 'Win32');
  await seek(page, 20);
  await page.keyboard.press('Control+l');
  expect(await at(page)).toBeCloseTo(20, 1);
  await page.keyboard.press('Alt+l');
  expect(await at(page)).toBeCloseTo(25, 1);
});

test('the jump is a setting, kept between 1 and 60 seconds, and the list shows it', async ({ page }) => {
  await load(page, 'MacIntel');
  await page.evaluate(() => {
    const m = document.getElementById('settings-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
    document.getElementById('settings-tab-playback').checked = true;
  });
  const field = page.locator('#setting-skip-seconds');
  await expect(field).toHaveValue('5');
  await field.fill('90');
  await field.dispatchEvent('change');
  await expect(field).toHaveValue('60');
  await field.fill('2');
  await field.dispatchEvent('change');
  await page.evaluate(() => { document.getElementById('settings-modal').checked = false; });
  await seek(page, 20);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Control+l');
  expect(await at(page)).toBeCloseTo(22, 1);
  await page.keyboard.press('Shift+Slash');
  await expect(page.locator('#shortcuts-list')).toContainText('Skip back 2 seconds');
  await expect(page.locator('#shortcuts-list')).toContainText('Play or pause');
});

test('the keys do nothing while a dialog is open', async ({ page }) => {
  await load(page, 'MacIntel');
  await seek(page, 20);
  await page.evaluate(() => { document.getElementById('info-modal').checked = true; });
  await page.keyboard.press('Control+l');
  expect(await at(page)).toBeCloseTo(20, 1);
});
