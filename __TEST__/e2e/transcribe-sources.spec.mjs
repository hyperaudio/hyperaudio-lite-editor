// #599 — a Transcribe tab could hold a file and a URL at once, and the engine
// used the file. Only the cloud tabs cleared one when the other was filled.
// Now every tab does, and once a transcription has started every file and URL
// field is emptied as the dialog closes, since a browser's file field cannot
// be emptied by hand.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const TABS = [
  { group: 'local_tabs', tab: 'Whisper', file: '#file-input', url: '#media', control: '#form-submit-btn' },
  { group: 'local_tabs', tab: 'Parakeet', file: '#parakeet-file-input', url: '#parakeet-media', control: '#parakeet-form-submit-btn' },
  { group: 'cloud_tabs', tab: 'Deepgram', file: '#deepgram-file', url: '#deepgram-media', control: '#transcribe-btn' },
];
const MEDIA = { name: 'clip.mp3', mimeType: 'audio/mpeg', buffer: readFileSync(new URL('../../test/test.mp3', import.meta.url)) };

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.evaluate(() => { document.getElementById('transcribe-modal').checked = true; });
});

const show = (page, { group, tab, url }) => page.evaluate(([group, tab, url]) => {
  document.getElementById(group === 'cloud_tabs' ? 'service-cloud' : 'service-local').checked = true;
  const radio = document.querySelector(`input[name="${group}"][aria-label="${tab}"]`);
  if (radio !== null) radio.checked = true;
  const details = document.querySelector(url).closest('details');
  if (details !== null) details.open = true;
}, [group, tab, url]);

const fileCount = (page, sel) => page.evaluate((s) => document.querySelector(s).files.length, sel);

for (const entry of TABS) {
  test(`${entry.tab}: a URL clears the file, and a file clears the URL`, async ({ page }) => {
    await show(page, entry);
    await page.setInputFiles(entry.file, MEDIA);
    expect(await fileCount(page, entry.file)).toBe(1);

    // typing alone keeps the file: the URL counts once the field is left
    await page.fill(entry.url, 'https://example.com/talk.mp4');
    expect(await fileCount(page, entry.file)).toBe(1);
    await page.locator(entry.url).blur();
    expect(await fileCount(page, entry.file)).toBe(0);
    if (entry.group === 'local_tabs') await expect(page.locator(entry.control)).not.toHaveClass(/btn-disabled/);

    await page.setInputFiles(entry.file, MEDIA);
    await expect(page.locator(entry.url)).toHaveValue('');
    expect(await fileCount(page, entry.file)).toBe(1);
  });
}

// the start control's own listeners are skipped, so no engine runs, but the
// label still closes the dialog; the file count the engine would have read
// is recorded
const swallowStart = (page, entry) => page.evaluate(([control, file]) => {
  window.__filesAtStart = null;
  document.querySelector(control).addEventListener('click', (e) => {
    window.__filesAtStart = document.querySelector(file).files.length;
    e.stopImmediatePropagation();
  }, true);
}, [entry.control, entry.file]);

const openFromFileMenu = (page) => page.evaluate(() => document.getElementById('upload-transcribe-btn').click());

test('after a transcription starts, the dialog opens with every file and URL field empty', async ({ page }) => {
  const [whisper, parakeet] = TABS;
  await show(page, parakeet);
  await page.fill(parakeet.url, 'https://example.com/old.mp4');
  await page.locator(parakeet.url).blur();
  await show(page, whisper);
  await page.setInputFiles(whisper.file, MEDIA);
  await expect(page.locator(whisper.control)).not.toHaveClass(/btn-disabled/);

  await swallowStart(page, whisper);
  await page.click(whisper.control);
  await expect(page.locator('#transcribe-modal')).not.toBeChecked();
  expect(await page.evaluate(() => window.__filesAtStart)).toBe(1);   // read before the fields emptied

  await openFromFileMenu(page);
  await expect(page.locator('#transcribe-modal')).toBeChecked();
  expect(await fileCount(page, whisper.file)).toBe(0);
  await expect(page.locator(parakeet.url)).toHaveValue('');
  await expect(page.locator(whisper.control)).toHaveClass(/btn-disabled/);
  await expect(page.locator(parakeet.control)).toHaveClass(/btn-disabled/);
});

test('Enter in the URL field starts from the URL, with the file already gone', async ({ page }) => {
  const [whisper] = TABS;
  await show(page, whisper);
  await page.setInputFiles(whisper.file, MEDIA);
  await swallowStart(page, whisper);
  await page.fill(whisper.url, 'https://example.com/talk.mp4');
  await page.press(whisper.url, 'Enter');
  await expect.poll(() => page.evaluate(() => window.__filesAtStart)).toBe(0);
});

test('Retranscribe after a transcription keeps the media it puts in the dialog', async ({ page }) => {
  const [whisper] = TABS;
  await show(page, whisper);
  await page.setInputFiles(whisper.file, MEDIA);
  await swallowStart(page, whisper);
  await page.click(whisper.control);
  await expect(page.locator('#transcribe-modal')).not.toBeChecked();

  const id = await page.evaluate(() => window.HyperaudioSave.library.currentId());
  expect(await page.evaluate((pid) => window.hyperaudioTranscribeFromProject(pid), id)).toBe(null);
  await expect(page.locator('#transcribe-modal')).toBeChecked();
  // the project's media, a file or a link, is in the tab, and it can start
  const sources = await page.evaluate(([file, url]) => document.querySelector(file).files.length
    + (document.querySelector(url).value !== '' ? 1 : 0), [whisper.file, whisper.url]);
  expect(sources).toBe(1);
  await expect(page.locator(whisper.control)).not.toHaveClass(/btn-disabled/);
});

test('without a transcription, closing and opening the dialog keeps the chosen file', async ({ page }) => {
  const [whisper] = TABS;
  await show(page, whisper);
  await page.setInputFiles(whisper.file, MEDIA);
  await page.click('#transcribe-modal + .modal label[aria-label="Close"]');
  await expect(page.locator('#transcribe-modal')).not.toBeChecked();
  await openFromFileMenu(page);
  expect(await fileCount(page, whisper.file)).toBe(1);
});
