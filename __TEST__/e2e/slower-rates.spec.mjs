// #840 — the slowest playback rate was 0.8×, too fast for correcting
// hard-to-follow speech. The play bar now offers 0.6× and 0.4× as well.
//
// The menu is the one place the rate is chosen, and it holds for every
// project and new file. The menu used to copy the player's rate, and Safari
// reads 0.4 back as 0.4000000059604645, so after a load the menu said 1×
// while Safari played at 0.4×.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

const reload = (page) => page.evaluate(() => new Promise((resolve) => {
  const v = document.getElementById('hyperplayer');
  v.addEventListener('loadedmetadata', () => setTimeout(resolve, 0), { once: true });
  v.src = v.currentSrc;
}));
const rates = (page) => page.evaluate(() => {
  const v = document.getElementById('hyperplayer');
  return [v.playbackRate, v.defaultPlaybackRate];
});

for (const rate of ['0.6', '0.4']) {
  test(`${rate}× sets the player's rate and carries over to new media`, async ({ page }) => {
    await page.selectOption('#playbar-rate', rate);
    for (const r of await rates(page)) expect(r).toBeCloseTo(Number(rate), 5);
    await reload(page);
    for (const r of await rates(page)) expect(r).toBeCloseTo(Number(rate), 5);
    await expect(page.locator('#playbar-rate')).toHaveValue(rate);
  });
}

test('back to 1× after 0.4× stays at 1× when new media loads', async ({ page }) => {
  await page.selectOption('#playbar-rate', '0.4');
  await page.selectOption('#playbar-rate', '1');
  await reload(page);
  expect(await rates(page)).toEqual([1, 1]);
});

test('a load that would reset the rate is put back to the menu', async ({ page }) => {
  await page.selectOption('#playbar-rate', '0.6');
  await page.evaluate(() => { document.getElementById('hyperplayer').defaultPlaybackRate = Math.fround(0.4); });
  await reload(page);
  expect((await rates(page))[0]).toBeCloseTo(0.6, 5);
});
