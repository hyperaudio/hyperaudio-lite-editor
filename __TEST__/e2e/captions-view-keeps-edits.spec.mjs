// #873 — opening the Captions view rebuilt the captions from the transcript
// every time, writing the player's track and the WebVTT and SRT links. The
// rows still showed imported or hand-edited captions, from their saved copy,
// but what played and what downloaded were the transcript's. Captions that
// don't follow the transcript are now only drawn from their rows.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const IMPORTED = 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello there\n\n00:00:00.500 --> 00:00:01.000\nfrom the video\n';

// the captions as the player, the WebVTT link and the SRT link have them
const captions = (page) => page.evaluate(() => {
  const read = (el, attr) => decodeURIComponent((el.getAttribute(attr) || '').replace(/^data:text\/(vtt|srt),/, ''));
  return {
    track: read(document.getElementById('hyperplayer-vtt'), 'src'),
    vtt: read(document.getElementById('download-vtt'), 'href'),
    srt: read(document.getElementById('download-srt'), 'href'),
  };
});
const cueTexts = (text) => text.split(/\n\n+/).map((block) => block.split('\n'))
  .filter((lines) => lines.some((l) => l.includes(' --> ')))
  .map((lines) => lines.slice(lines.findIndex((l) => l.includes(' --> ')) + 1).join(' ').trim());

// a word, not a speaker name, which captions leave out
const editWord = async (page, n) => {
  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(n).click();
  await page.keyboard.press('End');
  await page.keyboard.type('XYZ');
  await expect(page.locator('#hypertranscript')).toContainText('XYZ');
  await page.waitForTimeout(4000);   // past the wait after typing
};

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

test('imported captions stay on the video and in the downloads on opening the Captions view (#873)', async ({ page }, testInfo) => {
  const vtt = testInfo.outputPath('talk.vtt');
  fs.writeFileSync(vtt, IMPORTED);
  const video = testInfo.outputPath('talk.mp4');
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-vtt-dialog').checked = true; });
  await page.setInputFiles('#vtt-file', video);
  await page.setInputFiles('#vtt', vtt);
  await page.click('#file-import-vtt');
  await expect(page.locator('#hypertranscript')).toContainText('Hello there');
  await editWord(page, 0);

  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.waitForTimeout(500);
  const after = await captions(page);
  for (const text of [after.track, after.vtt, after.srt]) {
    expect(cueTexts(text)).toEqual(['Hello there', 'from the video']);
  }
  expect(after.vtt).toContain('00:00:00.500 --> 00:00:01.000');
});

test('hand-edited captions stay on the video and in the downloads on opening the Captions view again (#873)', async ({ page }) => {
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.fill('#captions-display .caption:first-child textarea.lines', 'EDITED LINE');
  await expect.poll(async () => (await captions(page)).vtt.includes('EDITED LINE')).toBe(true);

  await page.click('#transcript-editor-btn');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.waitForTimeout(500);
  const after = await captions(page);
  for (const text of [after.track, after.vtt, after.srt]) {
    expect(cueTexts(text)[0]).toBe('EDITED LINE');
  }
});

test('captions that follow the transcript still take its edits on opening the Captions view', async ({ page }) => {
  await editWord(page, 3);
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.waitForTimeout(500);
  const after = await captions(page);
  for (const text of [after.track, after.vtt, after.srt]) {
    expect(text).toContain('XYZ');
  }
});
