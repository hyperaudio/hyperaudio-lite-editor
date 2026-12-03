// #884 — File ▸ Export ▸ Hyperaudio JSON did nothing in the Captions view,
// and File ▸ Import ▸ Hyperaudio JSON ignored the file chosen there. The
// Captions view takes the transcript off the page and keeps a copy for the
// way back. The export now reads that copy, and the import goes back to the
// Transcript view before writing the new transcript.
import { test, expect, webkit } from '@playwright/test';
import fs from 'node:fs';

async function open(page) {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(() => page.evaluate(() => window.HyperaudioSave.library.currentId())).not.toBeNull();
}

async function exportJson(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => document.querySelector('export-json').click()),
  ]);
  return JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
}

async function openCaptionsView(page) {
  await page.click('#caption-editor-btn');
  await expect(page.locator('#hypertranscript')).toHaveCount(0);
}

async function importJson(page, name, json) {
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => document.querySelector('import-json').click());
  await (await chooser).setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
}

// An import from either view, followed through: a new project, its unsaved
// state once the tidy-up passes have run, and the Captions view built from it
async function importAndFollow(page, json, fromCaptions) {
  const before = await page.evaluate(() => window.HyperaudioSave.library.currentId());
  if (fromCaptions) await openCaptionsView(page);
  await importJson(page, 'zebra.json', json);
  await expect(page.locator('#hypertranscript')).toContainText('Zebra');
  await expect.poll(() => page.evaluate(() => window.HyperaudioSave.library.currentId())).not.toBe(before);
  await page.waitForTimeout(1500);
  const result = {
    view: await page.locator('#transcript-editor-btn').getAttribute('aria-pressed'),
    dirty: await page.locator('#project-save-btn').evaluate((b) => b.classList.contains('dirty')),
  };
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  result.captions = await page.evaluate(() => Array.from(document.querySelectorAll('#captions-display textarea, #captions-display input')).map((f) => f.value).join(' '));
  return result;
}

async function exportBothViews(page) {
  const transcript = await exportJson(page);
  await openCaptionsView(page);
  const captions = await exportJson(page);
  return { transcript, captions };
}

test.beforeEach(async ({ page }) => { await open(page); });

test('the Captions view exports the same Hyperaudio JSON as the Transcript view', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // a struck word too, so the struck state is compared
  await page.evaluate(() => {
    const word = document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)')[2];
    window.getSelection().selectAllChildren(word);
  });
  await page.waitForFunction(() => !document.getElementById('strikethrough').classList.contains('btn-disabled'));
  await page.click('#strikethrough');
  const { transcript, captions } = await exportBothViews(page);
  expect(transcript.words.length).toBeGreaterThan(0);
  expect(captions).toEqual(transcript);
  expect(errors).toEqual([]);
});

test('a Hyperaudio JSON imported in the Captions view lands as it does from the Transcript view', async ({ page, browser, baseURL }) => {
  const json = await exportJson(page);
  json.words[0].text = 'Zebra';
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fromCaptions = await importAndFollow(page, json, true);
  expect(errors).toEqual([]);

  const other = await (await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })).newPage();
  await open(other);
  const fromTranscript = await importAndFollow(other, json, false);

  expect(fromCaptions.view).toBe('true');
  expect(fromCaptions.captions).toContain('Zebra');
  expect(fromCaptions).toEqual(fromTranscript);
});

test('a refused file in the Captions view leaves the view as it was', async ({ page }) => {
  await openCaptionsView(page);
  await importJson(page, 'chat.json', []);
  await expect(page.locator('#recents-notice')).toContainText('chat.json');
  await expect(page.locator('#caption-editor-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#hypertranscript')).toHaveCount(0);
});

test('WebKit: Hyperaudio JSON export and import in the Captions view (#884)', async ({ baseURL }) => {
  let browser;
  try {
    browser = await webkit.launch();
  } catch (e) {
    test.skip(true, `WebKit build not installed: ${e.message}`);
    return;
  }
  try {
    const page = await (await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1280, height: 800 }, acceptDownloads: true })).newPage();
    await open(page);
    const { transcript, captions } = await exportBothViews(page);
    expect(captions).toEqual(transcript);
    await page.click('#transcript-editor-btn');
    const json = { ...transcript, words: transcript.words.map((w, i) => (i === 0 ? { ...w, text: 'Zebra' } : w)) };
    const result = await importAndFollow(page, json, true);
    expect(result.view).toBe('true');
    expect(result.captions).toContain('Zebra');
  } finally {
    await browser.close();
  }
});
