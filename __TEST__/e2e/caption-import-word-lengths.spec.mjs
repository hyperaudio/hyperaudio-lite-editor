// #875 — words imported from an SRT or VTT file had a start but no length,
// so captions rebuilt from the transcript ran on past their words: a 1 s clip
// imported as two captions came back as one caption to 5.8 s.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const IMPORTED = 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello there\n\n00:00:00.500 --> 00:00:01.000\nfrom the video\n';

test('imported words have lengths, and regenerated captions end with them (#875)', async ({ page }, testInfo) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  const vtt = testInfo.outputPath('talk.vtt');
  fs.writeFileSync(vtt, IMPORTED);
  const video = testInfo.outputPath('talk.mp4');
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-vtt-dialog').checked = true; });
  await page.setInputFiles('#vtt-file', video);
  await page.setInputFiles('#vtt', vtt);
  await page.click('#file-import-vtt');
  await expect(page.locator('#hypertranscript')).toContainText('Hello there');

  const words = await page.evaluate(() => [...document.querySelectorAll('#hypertranscript span[data-m]')]
    .map((s) => [s.textContent.trim(), Number(s.dataset.m), Number(s.dataset.d)]));
  expect(words).toEqual([['Hello', 0, 250], ['there', 250, 250], ['from', 500, 167], ['the', 667, 166], ['video', 833, 167]]);

  // Regenerate: the captions are rebuilt from these words
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  // open the Caption Regeneration dialog and press Confirm
  await page.evaluate(() => {
    document.getElementById('regenerate-captions-modal').checked = true;
    document.getElementById('regenerate-captions').click();
  });
  await expect.poll(() => page.evaluate(() =>
    decodeURIComponent(document.getElementById('download-vtt').getAttribute('href') || ''))).toContain('Hello there');
  const vttOut = await page.evaluate(() => decodeURIComponent(document.getElementById('download-vtt').getAttribute('href') || ''));
  const ends = [...vttOut.matchAll(/--> (\d\d:\d\d:\d\d\.\d{3})/g)].map((m) => m[1]);
  expect(ends.length).toBeGreaterThan(0);
  // the words end at 1 s, and the caption is held on a little longer for
  // reading time (caption.js), never the 5 s given to a word with no length
  const last = ends[ends.length - 1].split(':').reduce((t, v) => t * 60 + Number(v), 0);
  expect(last).toBeGreaterThanOrEqual(1);
  expect(last).toBeLessThan(2);
});
