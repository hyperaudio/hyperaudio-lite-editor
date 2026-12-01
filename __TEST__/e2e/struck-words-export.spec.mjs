// #876 — struck words: Hyperaudio JSON wrote them as ordinary words and its
// import dropped the mark, and an Edited media export cut them from the sound
// while edited or imported captions kept them, with nothing said.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const IMPORTED = 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello there\n\n00:00:00.500 --> 00:00:01.000\nfrom the video\n';
const struckWords = (page) => page.evaluate(() =>
  [...document.querySelectorAll('#hypertranscript span[data-m]')]
    .filter((s) => (s.style.textDecoration || '').includes('line-through'))
    .map((s) => s.textContent.trim()));
const strike = (page, n) => page.evaluate((i) => {
  document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)')[i].style.textDecoration = 'line-through';
}, n);

test('a struck word survives a Hyperaudio JSON export and import (#876)', async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await strike(page, 3);
  const struck = await struckWords(page);
  expect(struck.length).toBe(1);

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => document.querySelector('export-json').click()),
  ]);
  const chunks = [];
  for await (const c of await dl.createReadStream()) chunks.push(c);
  const json = Buffer.concat(chunks).toString('utf8');
  const words = JSON.parse(json).words;
  expect(words.filter((w) => w.struck === true).map((w) => w.text)).toEqual(struck);
  expect(words.filter((w) => w.struck !== undefined && w.struck !== true)).toEqual([]);

  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => document.querySelector('import-json').click());
  await (await chooser).setFiles({ name: 'struck.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await expect.poll(() => struckWords(page)).toEqual(struck);
});

// imported captions, one struck word, and an Edited media export with
// captions: the export asks first
const importAndStrike = async (page, testInfo) => {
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
  await page.waitForFunction(() => document.getElementById('hyperplayer').readyState >= 1);
};
const openEditedExport = async (page, edited = true) => {
  await page.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
  await page.selectOption('#export-format', 'wav');
  await page.evaluate((wantEdited) => {
    const src = document.getElementById(wantEdited ? 'export-source-edited' : 'export-source-entire');
    src.checked = true;
    src.dispatchEvent(new Event('change', { bubbles: true }));
    for (const [id, on] of [['export-zip', false], ['export-retime', false], ['export-project', false], ['export-vtt', true]]) {
      const box = document.getElementById(id);
      if (box && box.checked !== on) { box.checked = on; box.dispatchEvent(new Event('change', { bubbles: true })); }
    }
  }, edited);
};
const collect = (page) => {
  const files = [];
  page.on('download', async (d) => {
    const chunks = [];
    for await (const c of await d.createReadStream()) chunks.push(c);
    files.push({ name: d.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') });
  });
  return files;
};
const dialog = (page) => page.locator('#project-dialog.modal-open');
const done = (page) => page.waitForFunction(() =>
  document.getElementById('export-status').textContent.startsWith('Done'), null, { timeout: 120000 });

test('Edited media asks before exporting imported captions with a struck word, and Cancel stops (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await strike(page, 1);   // "there"
  await openEditedExport(page);
  const files = collect(page);
  await page.click('#export-start');
  await expect(dialog(page)).toContainText('Struck words may still be in the captions');
  await page.click('#project-dialog-cancel');
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(files).toEqual([]);
  await expect(page.locator('#export-start')).not.toHaveClass(/btn-disabled/);
});

test('Export as they are keeps the imported captions, struck word and all (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await strike(page, 1);
  await openEditedExport(page);
  const files = collect(page);
  await page.click('#export-start');
  await page.click('#project-dialog-confirm');   // Export as they are
  await done(page);
  await expect.poll(() => files.some((f) => f.name.endsWith('.vtt'))).toBe(true);
  expect(files.find((f) => f.name.endsWith('.vtt')).text).toContain('there');
});

test('Regenerate and export leaves the struck word out of the captions (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await strike(page, 1);
  await openEditedExport(page);
  const files = collect(page);
  await page.click('#export-start');
  // Regenerate and export is the default: Enter chooses it
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator('#project-dialog-extra')).toBeFocused();
  await page.keyboard.press('Enter');
  await done(page);
  // regenerated without opening the Caption Regeneration dialog
  expect(await page.evaluate(() => document.getElementById('regenerate-captions-modal').checked)).toBe(false);
  await expect.poll(() => files.some((f) => f.name.endsWith('.vtt'))).toBe(true);
  const vtt = files.find((f) => f.name.endsWith('.vtt')).text;
  expect(vtt).toContain('Hello');
  expect(vtt).not.toContain('there');
});

test('no question when the captions were imported but nothing is struck (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await openEditedExport(page);
  await page.click('#export-start');
  await done(page);
  await expect(dialog(page)).toHaveCount(0);
});

test('no question when the captions follow the transcript (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await page.evaluate(() => window.hyperaudioRegenerateCaptions());
  expect(await page.evaluate(() => window.hyperaudioCaptionsFollowTranscript())).toBe(true);
  await strike(page, 1);
  await openEditedExport(page);
  await page.click('#export-start');
  await done(page);
  await expect(dialog(page)).toHaveCount(0);
});

test('the dialog offers Cancel, Regenerate and export, Export as they are, in that order (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await strike(page, 1);
  await openEditedExport(page);
  await page.click('#export-start');
  await expect(dialog(page)).toBeVisible();
  const buttons = await page.evaluate(() => [...document.querySelectorAll('#project-dialog .modal-action button')]
    .filter((b) => b.style.display !== 'none').map((b) => b.textContent));
  expect(buttons).toEqual(['Cancel', 'Regenerate and export', 'Export as they are']);
  await page.click('#project-dialog-cancel');
});

test('the Entire media note says captions leave out struck words (#876)', async ({ page }, testInfo) => {
  await importAndStrike(page, testInfo);
  await strike(page, 1);
  await openEditedExport(page, false);
  await expect(page.locator('#export-source-note')).toContainText('Captions leave out struck words, unless they were edited or imported.');
});
