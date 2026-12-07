// #874 — the captions were rebuilt from the transcript only if the transcript
// still had the cursor when the wait after typing ended. Clicking away
// straight after an edit, or editing through Find and replace, left the
// captions without it. An edit to the transcript now marks the captions as
// behind it, and the next settle pass rebuilds them.
import { test, expect } from '@playwright/test';

// the captions as the player, the WebVTT link and the SRT link have them
const captions = (page) => page.evaluate(() => {
  const read = (el, attr) => decodeURIComponent((el.getAttribute(attr) || '').replace(/^data:text\/(vtt|srt),/, ''));
  return [
    read(document.getElementById('hyperplayer-vtt'), 'src'),
    read(document.getElementById('download-vtt'), 'href'),
    read(document.getElementById('download-srt'), 'href'),
  ];
});

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(async () => (await captions(page))[0].length).toBeGreaterThan(0);
});

test('a correction reaches the captions when you click away straight after it (#874)', async ({ page }) => {
  // a word, not a speaker name, which captions leave out
  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(3).click();
  await page.keyboard.press('End');
  await page.keyboard.type('XYZ');
  await page.waitForTimeout(200);
  await page.mouse.click(5, 5);   // away from the transcript
  await expect(page.locator('#hypertranscript')).toContainText('XYZ');
  await expect.poll(async () => (await captions(page)).every((c) => c.includes('XYZ')), { timeout: 8000 }).toBe(true);
});

test('Replace All reaches the captions (#874)', async ({ page }) => {
  expect((await captions(page))[0]).toContain('Hyperaudio');   // the video's captions
  await page.evaluate(() => {
    const sb = document.querySelector('#search-box');
    sb.value = 'Hyperaudio';
    sb.dispatchEvent(new KeyboardEvent('keyup'));
    document.getElementById('find-replace-toggle').click();
    document.getElementById('replace-box').value = 'Hyperaudioo';
  });
  await page.click('#replace-all');
  await expect(page.locator('#hypertranscript')).toContainText('Hyperaudioo');
  await expect.poll(async () => (await captions(page)).every((c) => c.includes('Hyperaudioo')), { timeout: 8000 }).toBe(true);
});

test('hand-edited captions are not rebuilt by a transcript edit and a click away (#874)', async ({ page }) => {
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.fill('#captions-display .caption:first-child textarea.lines', 'EDITED LINE');
  await expect.poll(async () => (await captions(page))[1].includes('EDITED LINE')).toBe(true);
  await page.click('#transcript-editor-btn');
  await page.waitForSelector('#hypertranscript [data-m]');

  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(3).click();
  await page.keyboard.press('End');
  await page.keyboard.type('XYZ');
  await page.waitForTimeout(200);
  await page.mouse.click(5, 5);
  await page.waitForTimeout(5000);
  for (const c of await captions(page)) {
    expect(c).toContain('EDITED LINE');
    expect(c).not.toContain('XYZ');
  }
});
