// Text that comes from outside the editor – an imported caption or Deepgram
// file, a playlist – is shown as text, never as markup. The markers below are
// inert attributes: their presence in the page is what is checked.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(() => page.evaluate(() => window.HyperaudioSave.library.currentId())).not.toBeNull();
});

test('an imported VTT keeps its styling tags bare, its <font> text, and its other tags as text', async ({ page }, testInfo) => {
  const vtt = testInfo.outputPath('styled.vtt');
  fs.writeFileSync(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n'
    + 'Tab <b\tdata-probe="1">bold</b> space <i data-probe="2">it</i> <font color="#ff0">yellow words</font> <img data-probe="3"> end\n');
  const video = testInfo.outputPath('talk.mp4');
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-vtt-dialog').checked = true; });
  await page.setInputFiles('#vtt-file', video);
  await page.setInputFiles('#vtt', vtt);
  await page.click('#file-import-vtt');
  await expect(page.locator('#hypertranscript')).toContainText('end');
  const res = await page.evaluate(() => {
    const t = document.getElementById('hypertranscript');
    return {
      probes: t.querySelectorAll('[data-probe]').length,
      bold: t.querySelectorAll('b').length,
      italic: t.querySelectorAll('i').length,
      font: t.querySelectorAll('font').length,
      text: t.textContent.replace(/\s+/g, ' ').trim(),
    };
  });
  expect(res.probes).toBe(0);
  expect(res.bold).toBe(1);
  expect(res.italic).toBe(1);
  expect(res.font).toBe(0);
  expect(res.text).toContain('yellow words');
  expect(res.text).toContain('<img data-probe="3">');
});

test('a Deepgram JSON import shows its summary, topics and language as text', async ({ page }, testInfo) => {
  const json = { results: {
    channels: [{ detected_language: 'en<b data-probe="lang">x</b>', alternatives: [{ transcript: 'hello there', words: [
      { word: 'hello', punctuated_word: 'hello', start: 0, end: 0.5, speaker: 0 },
      { word: 'there', punctuated_word: 'there', start: 0.5, end: 1, speaker: 0 }] }] }],
    summary: { short: 'Sum <b data-probe="summary">x</b>' },
    topics: { segments: [{ topics: [{ topic: 'Topic <i data-probe="topic">y</i>' }] }] },
  } };
  const video = testInfo.outputPath('talk.mp4');
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-deepgram-json-dialog').checked = true; });
  await page.setInputFiles('#deepgram-json-file', video);
  await page.setInputFiles('#deepgram-json', { name: 'probe.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
  await page.click('#file-import-deepgram-json');
  await expect(page.locator('#hypertranscript')).toContainText('hello');
  await expect(page.locator('#summary')).toContainText('Sum <b data-probe="summary">x</b>');
  await expect(page.locator('#topics')).toContainText('Topic <i data-probe="topic">y</i>');
  expect(await page.evaluate(() => document.querySelectorAll('#summary [data-probe], #topics [data-probe], #transcription-info [data-probe]').length)).toBe(0);
});

test('the Project info panel writes what it is given as text', async ({ page }) => {
  await page.evaluate(() => window.setTranscriptionInfo({ service: 'S <b data-probe="svc">x</b>', model: 'M', language: 'L <i data-probe="lang">y</i>' }));
  const info = page.locator('#transcription-info');
  await expect(info).toContainText('S <b data-probe="svc">x</b>');
  await expect(info).toContainText('L <i data-probe="lang">y</i>');
  expect(await page.evaluate(() => document.querySelectorAll('#transcription-info [data-probe]').length)).toBe(0);
  expect(await page.evaluate(() => document.querySelectorAll('#transcription-info p strong').length)).toBe(3);
});

test('an encrypted HLS stream is refused, and its method shown only if it is a plain name', async ({ page, context }) => {
  test.setTimeout(90000);
  await context.route('**/js/whisper.worker.js*', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const URL_ = 'https://probe.example.com/live/stream.m3u8';
  await page.route(URL_, (route) => route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl',
    body: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-KEY:METHOD=<b/data-probe=1>X</b>\n#EXTINF:4,\nseg1.ts\n#EXT-X-ENDLIST\n' }));
  await page.evaluate((url) => {
    const field = document.querySelector('#media');
    field.value = url;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#form-submit-btn').click();
    document.getElementById('transcribe-modal').checked = false;
  }, URL_);
  const card = page.locator('#hypertranscript');
  await expect(card).toContainText('This stream is encrypted', { timeout: 40000 });
  await expect(card).not.toContainText('data-probe');
  expect(await page.evaluate(() => document.querySelectorAll('#hypertranscript [data-probe]').length)).toBe(0);
});

test('the Interactive Transcript export keeps an HLS address with a quote inside its src', async ({ page }) => {
  const hls = 'https://probe.example.com/live/a"data-probe="1<img data-probe=2>.m3u8';
  await page.evaluate(async (u) => {
    await window.attachMediaPlayback(document.getElementById('hyperplayer'), u, true);
  }, hls);
  await page.evaluate(() => {
    const modal = document.getElementById('interactive-export-modal');
    modal.checked = false;
    modal.checked = true;
    modal.dispatchEvent(new Event('change'));
  });
  const downloadPromise = page.waitForEvent('download');
  await page.click('#interactive-export-download');
  const html = fs.readFileSync(await (await downloadPromise).path(), 'utf8');
  // the media fails to load, so the page's own missing-media note runs too
  await page.route('https://probe.example.com/**', (route) => route.abort());
  await page.setContent(html);
  await expect(page.locator('#media-missing-note')).toContainText('<img data-probe=2>');
  const res = await page.evaluate(() => ({
    probes: document.querySelectorAll('[data-probe]').length,
    src: document.getElementById('hyperplayer').getAttribute('src'),
  }));
  expect(res.probes).toBe(0);
  expect(res.src).toBe(hls);
});
