// #878 — the "new project" checkbox in Export media said "struck words
// removed, safe to share" for every choice, but with Entire media nothing is
// cut and the project keeps every struck word. The note now follows the
// choice.
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { ladderWav, transcriptHtml } from './helpers.mjs';

const require = createRequire(import.meta.url);
const save = require('../../js/hyperaudio-save.js'); // pure layer only under node
const JSZip = require('jszip');

const choose = (page, id) => page.evaluate((radioId) => {
  const r = document.getElementById(radioId);
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
}, id);
const note = (page) => page.locator('#export-project-note');

test.beforeEach(async ({ page }) => {
  const wav = ladderWav(10);
  await page.route('**/__ladder.wav', (route) => route.fulfill({ body: wav, contentType: 'audio/wav' }));
  await page.goto('/index.html');
  await page.waitForFunction(() => typeof window.getPlayableSections === 'function');
  await page.evaluate(async () => {
    const blob = await (await fetch('/__ladder.wav')).blob();
    document.getElementById('hyperplayer').src = URL.createObjectURL(blob);
  });
  await page.waitForFunction(() => {
    const p = document.getElementById('hyperplayer');
    return p.readyState >= 1 && p.duration > 9;
  });
  // one word per second; second 3 struck
  const words = Array.from({ length: 10 }, (_, i) => [i * 1000, 1000, i === 3 ? 1 : 0]);
  await page.evaluate((html) => { document.getElementById('hypertranscript').innerHTML = html; }, transcriptHtml(words));
  await page.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
});

test('the new project\'s note follows the choice (#878)', async ({ page }) => {
  await choose(page, 'export-source-entire');
  await expect(note(page)).toHaveText('nothing cut, struck words kept');
  await choose(page, 'export-source-edited');
  await expect(note(page)).toHaveText('edits applied, struck words removed, safe to share');
  await choose(page, 'export-source-entire');
  await expect(note(page)).toHaveText('nothing cut, struck words kept');
});

test('an Entire media export\'s new project keeps its struck word, as its note says (#878)', async ({ page }) => {
  await page.selectOption('#export-format', 'wav');
  await choose(page, 'export-source-entire');
  await page.evaluate(() => {
    for (const id of ['export-retime', 'export-vtt', 'export-srt', 'export-burn', 'export-zip']) {
      const c = document.getElementById(id);
      if (c) c.checked = false;
    }
    document.getElementById('export-project').checked = true;
    document.getElementById('export-name').value = 'entire';
  });
  const first = page.waitForEvent('download');
  await page.click('#export-start');
  await first;
  const second = await page.waitForEvent('download');
  await page.waitForFunction(() => document.getElementById('export-status').textContent.startsWith('Done'));
  expect(second.suggestedFilename()).toBe('entire.hyperaudio');
  const fs = await import('node:fs/promises');
  const res = await save.unzipProject(new Uint8Array(await fs.readFile(await second.path())), JSZip);
  expect(res.project.transcript.words.length).toBe(10);
  expect(res.project.transcript.words.filter((w) => w.struck === true).length).toBe(1);
});
