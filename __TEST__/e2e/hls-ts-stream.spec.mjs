// #904 — transcribing from an HLS stream whose playlist lists its versions,
// with MPEG-TS segments and the sound muxed in, as a Bluesky video's does.
// The reader took the version list for segments, then looked for an MP4
// header in what it fetched: "Could not read the audio track (MP4 moov not
// found)". It now follows the cheapest version and decodes the TS segments.
import { test, expect } from '@playwright/test';

test('the sound of a multivariant MPEG-TS stream is read, from its cheapest version', async ({ page }) => {
  const asked = [];
  await page.route('https://media.example/stream/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    asked.push(path);
    const name = path.split('/').pop();
    if (name === 'missing.m3u8') return route.fulfill({ status: 404, body: '' });
    route.fulfill({ path: '__TEST__/fixtures/hls-6s/' + name, contentType: name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
  });
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  const seconds = await page.evaluate(async () => (await readAudioFromHls('https://media.example/stream/master.m3u8')).length / 16000);
  expect(seconds).toBeGreaterThan(5.5);
  expect(seconds).toBeLessThan(6.5);
  expect(asked).toContain('/stream/low/playlist.m3u8');
  expect(asked.some((p) => p.includes('/high/'))).toBe(false);
});
