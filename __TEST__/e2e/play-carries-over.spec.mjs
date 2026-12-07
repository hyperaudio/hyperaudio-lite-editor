// #868 — play pressed on a project with no media left the empty player
// waiting to play, so the next project opened started playing by itself, and
// its words never highlighted until a pause and another play.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { pollPage } from './helpers.mjs';

const importWithVtt = async (page, testInfo, videoName) => {
  const vtt = testInfo.outputPath(`${videoName}.vtt`);
  fs.writeFileSync(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello there\n\n00:00:00.500 --> 00:00:01.000\nfrom the video\n');
  const video = testInfo.outputPath(videoName);
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-vtt-dialog').checked = true; });
  await page.setInputFiles('#vtt-file', video);
  await page.setInputFiles('#vtt', vtt);
  await page.click('#file-import-vtt');
  await expect(page.locator('#hypertranscript')).toContainText('Hello there');
  await pollPage(page, async () => {
    const id = window.HyperaudioSave.library.currentId();
    const e = (await window.HyperaudioSave.library.list()).find((p) => p.id === id);
    return !!(e && e.media && e.media.kind === 'original');
  });
  return page.evaluate(() => window.HyperaudioSave.library.currentId());
};

test('play pressed on a project with no media does not carry into the next project (#868)', async ({ page }, testInfo) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  const withMedia = await importWithVtt(page, testInfo, 'with-media.mp4');
  const without = await importWithVtt(page, testInfo, 'without-media.mp4');
  // the second project's media goes missing, once its copy into storage is done
  await expect.poll(() => page.evaluate(async (id) => {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await (await (await root.getDirectoryHandle('work')).getDirectoryHandle(id)).getDirectoryHandle('media');
      await dir.removeEntry('without-media.mp4');
      return true;
    } catch (e) { return false; }
  }, without), { timeout: 15000 }).toBe(true);

  // 1. open the project whose media is missing (from another, as it is still
  // the open one): the player is emptied
  await page.evaluate((id) => window.HyperaudioSave.library.open(id), withMedia);
  await page.evaluate((id) => window.HyperaudioSave.library.open(id), without);
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').getAttribute('src'))).toBeNull();
  // 2. press play: nothing to play, but the player is left waiting to
  await page.evaluate(() => { document.getElementById('hyperplayer').play().catch(() => {}); });
  expect(await page.evaluate(() => document.getElementById('hyperplayer').paused)).toBe(false);
  await page.evaluate(() => {
    const m = document.getElementById('project-dialog');
    if (m) m.classList.remove('modal-open');
  });

  // 3. open the project with media: it opens paused
  await page.evaluate((id) => window.HyperaudioSave.library.open(id), withMedia);
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').readyState)).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.getElementById('hyperplayer').paused)).toBe(true);
  expect(await page.evaluate(() => document.getElementById('hyperplayer').currentTime)).toBe(0);

  // and its words highlight on the first play
  await page.evaluate(() => document.getElementById('hyperplayer').play());
  await expect(page.locator('#hypertranscript span[data-m].active')).not.toHaveCount(0);
});
