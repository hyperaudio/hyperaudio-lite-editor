// The sidebar button stopped answering its first click after a transcript
// loaded. Each load added another copy of its click handler, each with its own
// idea of whether the sidebar was open, so with the sidebar closed one copy
// opened it and the next closed it again in the same click.
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { ladderWav } from './helpers.mjs';

const require = createRequire(import.meta.url);
const save = require('../../js/hyperaudio-save.js');
const JSZip = require('jszip');

const project = (word) => save.zipProject({
  json: save.serializeProjectJson(save.buildProjectJson({
    generatorVersion: 'e2e',
    created: '2026-12-04T09:00:00Z',
    modified: '2026-12-04T09:00:00Z',
    media: { kind: 'original', path: 'media/tone.wav', url: null, filename: 'tone.wav', mimeType: 'audio/wav', durationSeconds: 2, sizeBytes: 0 },
    options: {},
    texts: { title: word },
    hasOriginal: true,
    transcript: { words: [{ start: 0.3, end: 0.8, text: word }, { start: 0.8, end: 1.2, text: 'there' }], paragraphs: [{ speaker: null, start: 0.3, end: 1.2 }] },
  })),
  html: '',
  originalJson: JSON.stringify({ words: [], paragraphs: [] }),
  media: { name: 'tone.wav', data: ladderWav(2) },
}, JSZip, 'nodebuffer');

const sidebar = (page) => page.evaluate(() => ({
  open: document.querySelector('.side-panel').style.left !== '-400px',
  pressed: document.querySelector('#sidebar-toggle').getAttribute('aria-pressed'),
}));

async function importJson(page, word) {
  const json = { words: [{ start: 0.3, end: 0.8, text: word }, { start: 0.8, end: 1.2, text: 'there' }], paragraphs: [{ speaker: null, start: 0.3, end: 1.2 }] };
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => document.querySelector('import-json').click());
  await (await chooser).setFiles({ name: `${word}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
  await expect(page.locator('#hypertranscript')).toContainText(word);
}

async function openProject(page, testInfo, word) {
  const file = testInfo.outputPath(`${word}.hyperaudio`);
  fs.writeFileSync(file, await project(word));
  await page.setInputFiles('#project-open-input', file);
  await expect(page.locator('#hypertranscript')).toContainText(word);
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(() => page.evaluate(() => window.HyperaudioSave.library.currentId())).not.toBeNull();
});

test('a closed sidebar opens with one click after a Hyperaudio JSON import', async ({ page }) => {
  await page.click('#sidebar-toggle');
  expect(await sidebar(page)).toEqual({ open: false, pressed: 'false' });
  await importJson(page, 'Apple');
  await page.click('#sidebar-toggle');
  expect(await sidebar(page)).toEqual({ open: true, pressed: 'true' });
});

test('a closed sidebar opens with one click after opening a project', async ({ page }, testInfo) => {
  await page.click('#sidebar-toggle');
  await openProject(page, testInfo, 'Banana');
  await page.click('#sidebar-toggle');
  expect(await sidebar(page)).toEqual({ open: true, pressed: 'true' });
});

test('after several loads, each click toggles the sidebar once', async ({ page }) => {
  for (const word of ['Cherry', 'Damson', 'Elder']) await importJson(page, word);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    await page.click('#sidebar-toggle');
    seen.push(await sidebar(page));
  }
  expect(seen).toEqual([
    { open: false, pressed: 'false' }, { open: true, pressed: 'true' },
    { open: false, pressed: 'false' }, { open: true, pressed: 'true' },
  ]);
});

test('back from a narrow window after a load, the button still says what is on screen', async ({ page }) => {
  await page.click('#sidebar-toggle');
  await importJson(page, 'Fig');
  await page.setViewportSize({ width: 800, height: 900 });
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(() => sidebar(page)).toEqual({ open: false, pressed: 'false' });
});
