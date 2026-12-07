// #866 — exporting the entire media copied the source's tracks into the new
// container whenever it could hold them, so an MP3 exported to M4A came out
// as MP3 inside an M4A, which macOS cannot play. MP4 now copies only H.264
// with AAC, and M4A only AAC. Anything else goes through the edited
// pipeline and comes out as the codecs the format promises.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ladderWav } from './helpers.mjs';

const MP3 = readFileSync(new URL('../../test/test.mp3', import.meta.url));
const MP4 = readFileSync(new URL('../fixtures/video-320x240.mp4', import.meta.url));   // H.264 + AAC
// VP9 + Vorbis, 320×240, its first frame at 0.003 s rather than 0
const WEBM = readFileSync(new URL('../fixtures/video-320x240-vp9-vorbis.webm', import.meta.url));

const load = async (page, body, type, name) => {
  await page.route(`**/__${name}`, (route) => route.fulfill({ body, contentType: type }));
  await page.goto('/index.html');
  await page.waitForFunction(() => typeof window.getPlayableSections === 'function');
  await page.evaluate(async (n) => {
    const blob = await (await fetch(`/__${n}`)).blob();
    document.getElementById('hyperplayer').src = URL.createObjectURL(blob);
  }, name);
  await page.waitForFunction(() => document.getElementById('hyperplayer').readyState >= 1);
  await page.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
  return page.evaluate(() => [...document.getElementById('export-format').options].map((o) => o.value));
};

// every status the run shows, and the codecs inside the file it downloads
const exportEntire = async (page, format) => {
  await page.selectOption('#export-format', format);
  await page.evaluate(() => {
    const src = document.getElementById('export-source-entire');
    src.checked = true;
    src.dispatchEvent(new Event('change', { bubbles: true }));
    for (const id of ['export-zip', 'export-retime', 'export-vtt', 'export-srt', 'export-project']) {
      const box = document.getElementById(id);
      if (box && box.checked) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    window.__statuses = [];
    new MutationObserver(() => window.__statuses.push(document.getElementById('export-status').textContent))
      .observe(document.getElementById('export-status'), { childList: true, characterData: true, subtree: true });
  });
  const files = [];
  page.on('download', async (d) => {
    const chunks = [];
    for await (const c of await d.createReadStream()) chunks.push(c);
    files.push({ name: d.suggestedFilename(), bytes: Buffer.concat(chunks) });
  });
  await page.click('#export-start');
  await page.waitForFunction(() => document.getElementById('export-status').textContent.startsWith('Done'), null, { timeout: 120000 });
  await expect.poll(() => files.some((f) => f.name.endsWith(`.${format}`))).toBe(true);
  const media = files.find((f) => f.name.endsWith(`.${format}`));
  const codecs = await page.evaluate(async (b64) => {
    const mb = await import('mediabunny');   // the editor's import map
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BufferSource(bytes.buffer) });
    const v = await input.getPrimaryVideoTrack();
    const a = await input.getPrimaryAudioTrack();
    return {
      video: v ? await v.getCodec() : null,
      audio: a ? await a.getCodec() : null,
      size: v ? [await v.getDisplayWidth(), await v.getDisplayHeight()] : null,
      duration: await input.computeDuration(),
    };
  }, media.bytes.toString('base64'));
  const source = await page.evaluate(() => document.getElementById('hyperplayer').duration);
  const { duration, ...rest } = codecs;
  return { statuses: await page.evaluate(() => window.__statuses), codecs: rest, duration, source, bytes: media.bytes };
};

test('an MP3 exported whole to M4A comes out as AAC (#866)', async ({ page }) => {
  const offered = await load(page, MP3, 'audio/mpeg', 'talk.mp3');
  test.skip(!offered.includes('m4a'), 'this browser cannot encode AAC (M4A)');
  const { statuses, codecs, duration, source } = await exportEntire(page, 'm4a');
  expect(codecs.audio).toBe('aac');
  expect(codecs.size).toBe(null);
  expect(Math.abs(duration - source)).toBeLessThan(0.1);   // the whole file, not cut short
  expect(statuses.some((s) => s.startsWith('Exporting entire media (converting to AAC)'))).toBe(true);
});

test('an H.264 and AAC MP4 exported whole to MP4 is still a straight copy (#866)', async ({ page }) => {
  const offered = await load(page, MP4, 'video/mp4', 'clip.mp4');
  test.skip(!offered.includes('mp4'), 'this browser cannot encode H.264 and AAC (MP4)');
  const { statuses, codecs } = await exportEntire(page, 'mp4');
  expect(codecs).toEqual({ video: 'avc', audio: 'aac', size: [320, 240] });
  expect(statuses).toContain('Exporting entire media…');
  expect(statuses.some((s) => s.includes('converting'))).toBe(false);
});

// the WebM's first frame is not at 0, and the size used to fall back to
// 640×360, squashing a 4:3 picture to 16:9
test('a VP9 and Vorbis WebM exported whole to MP4 comes out as H.264 and AAC, the same size (#866)', async ({ page }) => {
  const offered = await load(page, WEBM, 'video/webm', 'clip.webm');
  test.skip(!offered.includes('mp4'), 'this browser cannot encode H.264 and AAC (MP4)');
  const { statuses, codecs, duration, source } = await exportEntire(page, 'mp4');
  expect(codecs).toEqual({ video: 'avc', audio: 'aac', size: [320, 240] });
  expect(Math.abs(duration - source)).toBeLessThan(0.1);
  expect(statuses.some((s) => s.startsWith('Exporting entire media (converting to H.264 and AAC)'))).toBe(true);
});

// WAV goes through the edited pipeline too (#866), and keeps the source's
// rate: the lift for low-rate audio (#579) is for the AAC encoder only
test('a 16 kHz WAV exported whole to WAV keeps its rate and its length (#866)', async ({ page }) => {
  await load(page, ladderWav(3, 16000), 'audio/wav', 'low.wav');
  const { bytes, duration } = await exportEntire(page, 'wav');
  const fmtAt = bytes.indexOf('fmt ');
  expect(bytes.readUInt32LE(fmtAt + 12)).toBe(16000);
  expect(Math.abs(duration - 3)).toBeLessThan(0.05);
});
