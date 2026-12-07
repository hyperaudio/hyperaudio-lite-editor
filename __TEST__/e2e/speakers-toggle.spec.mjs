// #883 — the Speakers toggle. Opening a project saved with Speakers off, while
// the toggle was already off, left its names showing. And turning Speakers
// back on removed the names' whole style, which also holds a strike.
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { ladderWav } from './helpers.mjs';

const require = createRequire(import.meta.url);
const save = require('../../js/hyperaudio-save.js');
const JSZip = require('jszip');

const project = (title, speaker, word, view = { showSpeakers: false, showTimecodes: false }) => save.zipProject({
  json: save.serializeProjectJson(save.buildProjectJson({
    generatorVersion: 'e2e',
    created: '2026-12-03T09:00:00Z',
    modified: '2026-12-03T09:00:00Z',
    media: { kind: 'original', path: 'media/tone.wav', url: null, filename: 'tone.wav', mimeType: 'audio/wav', durationSeconds: 2, sizeBytes: 0 },
    options: view === null ? {} : { view },
    texts: { title },
    hasOriginal: true,
    transcript: { words: [{ start: 0.3, end: 0.8, text: word }, { start: 0.8, end: 1.2, text: 'there' }], paragraphs: [{ speaker, start: 0.3, end: 1.2 }] },
  })),
  html: '',
  originalJson: JSON.stringify({ words: [], paragraphs: [] }),
  media: { name: 'tone.wav', data: ladderWav(2) },
}, JSZip, 'nodebuffer');

const setSpeakers = (page, on) => page.evaluate((v) => {
  const t = document.getElementById('show-speakers');
  t.checked = v;
  t.dispatchEvent(new Event('change'));
}, on);

const shownSpeakers = (page) => page.evaluate(() => [...document.querySelectorAll('#hypertranscript .speaker')]
  .filter((s) => getComputedStyle(s).display !== 'none').map((s) => s.textContent.trim()));

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

test('projects saved with Speakers off open with their names hidden, one after another (#883)', async ({ page }, testInfo) => {
  page.on('dialog', (d) => d.accept());
  await setSpeakers(page, false);
  for (const [title, speaker, word] of [['First', 'Ana', 'Hello'], ['Second', 'Ben', 'Goodbye']]) {
    const file = testInfo.outputPath(`${title}.hyperaudio`);
    fs.writeFileSync(file, await project(title, speaker, word));
    await page.setInputFiles('#project-open-input', file);
    await expect(page.locator('#hypertranscript')).toContainText(word);
    await expect(page.locator('#hypertranscript .speaker')).toHaveCount(1);
    expect(await shownSpeakers(page)).toEqual([]);
    expect(await page.evaluate(() => document.getElementById('show-speakers').checked)).toBe(false);
    // opening is not an edit
    await expect(page.locator('#project-save-btn')).not.toHaveClass(/dirty/);
  }
});

test('a project with no saved Speakers setting follows the toggle (#883)', async ({ page }, testInfo) => {
  page.on('dialog', (d) => d.accept());
  await setSpeakers(page, false);
  const file = testInfo.outputPath('nosetting.hyperaudio');
  fs.writeFileSync(file, await project('No setting', 'Cara', 'Morning', null));
  await page.setInputFiles('#project-open-input', file);
  await expect(page.locator('#hypertranscript')).toContainText('Morning');
  await expect(page.locator('#hypertranscript .speaker')).toHaveCount(1);
  expect(await shownSpeakers(page)).toEqual([]);
});

test('undo and redo keep speaker names hidden with Speakers off (#883)', async ({ page }) => {
  await setSpeakers(page, false);
  expect(await shownSpeakers(page)).toEqual([]);
  await page.evaluate(() => {
    const w = document.querySelectorAll('#hypertranscript [data-m]:not(.speaker)')[2];
    const r = document.createRange(); r.setStart(w.firstChild, 1); r.collapse(true);
    document.getElementById('hypertranscript').focus();
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.keyboard.type('zz');
  await page.waitForTimeout(1500);
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  await page.keyboard.press(mac ? 'Meta+z' : 'Control+z');
  await expect(page.locator('#hypertranscript')).not.toContainText('zz');
  expect(await shownSpeakers(page)).toEqual([]);
  await page.keyboard.press(mac ? 'Meta+Shift+z' : 'Control+Shift+z');
  await expect(page.locator('#hypertranscript')).toContainText('zz');
  expect(await shownSpeakers(page)).toEqual([]);
});

test('a struck speaker name stays struck when Speakers is turned off and on (#883)', async ({ page }) => {
  await page.evaluate(() => {
    const ht = document.getElementById('hypertranscript');
    const label = ht.querySelector('.speaker');
    const word = label.nextElementSibling;
    const r = document.createRange();
    r.setStart(label.firstChild, 0);
    r.setEnd(word.firstChild, word.textContent.trimEnd().length);
    ht.focus();
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  // the button turns on once the selection is seen
  await expect(page.locator('#strikethrough')).not.toHaveClass(/btn-disabled/);
  await page.evaluate(() => document.getElementById('strikethrough').click());
  const struck = () => page.evaluate(() => (document.querySelector('#hypertranscript .speaker').style.textDecoration || '').includes('line-through'));
  expect(await struck()).toBe(true);
  await setSpeakers(page, false);
  await setSpeakers(page, true);
  expect(await struck()).toBe(true);
  expect(await shownSpeakers(page)).toContain('[Mark]');
});
