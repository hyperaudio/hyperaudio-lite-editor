// #838 — the time next to the progress message counted from pressing
// Transcribe, so on a first run the time shown while transcribing included
// the model download. Each step now has its own clock. The model never runs
// here: each engine's worker is replaced by a script that downloads for a
// few seconds and then transcribes.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { ladderWav } from './helpers.mjs';

const scripted = (result) => `
const post = (m) => self.postMessage(m);
self.addEventListener('message', async (e) => {
  if (e.data.type !== 'INFERENCE_REQUEST') return;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let p = 0; p <= 100; p += 20) { post({ type: 'progress', phase: 'download', progress: p }); await wait(500); }
  post({ type: 'device', device: 'wasm', dtype: 'fp32' });
  post({ type: 'progress', phase: 'transcribe', progress: null, detail: { window: 0, windows: 1, stage: 'run', seconds: 3 } });
  await wait(1500);
  post({ type: 'progress', phase: 'transcribe', progress: null, detail: { window: 0, windows: 1, stage: 'done', runMs: 1500 } });
  post({ type: 'result', output: ${JSON.stringify(result)} });
});
`;

const ENGINES = [
  { name: 'Whisper', worker: '**/js/whisper.worker.js*', file: '#file-input', submit: '#form-submit-btn',
    result: { chunks: [{ text: ' hello', timestamp: [0.5, 0.9] }], seconds: 1.5 } },
  { name: 'Parakeet', worker: '**/js/parakeet.worker.js*', file: '#parakeet-file-input', submit: '#parakeet-form-submit-btn',
    result: { words: [{ word: 'hello', start: 0.5, end: 0.9 }], seconds: 1.5 } },
];

for (const engine of ENGINES) {
  test(`${engine.name}: the time shown while transcribing leaves out the model download`, async ({ page, context }, testInfo) => {
    await context.route(engine.worker, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: scripted(engine.result) }));
    await page.goto('/index.html');
    await page.waitForSelector('#hypertranscript [data-m]');
    const readings = [];
    const sampler = setInterval(async () => {
      const t = await page.evaluate(() => (document.querySelector('#hypertranscript .transcribing-msg') || {}).textContent || '').catch(() => '');
      const m = /^([^\s…]+).*\((\d+)s\)\s*$/.exec(t);
      if (m) readings.push({ step: m[1], seconds: Number(m[2]) });
    }, 100);
    const wavPath = testInfo.outputPath('tone.wav');
    writeFileSync(wavPath, ladderWav(3));
    await page.setInputFiles(engine.file, wavPath);
    await page.evaluate((s) => document.querySelector(s).click(), engine.submit);
    await expect(page.locator('#hypertranscript')).toContainText('hello', { timeout: 30000 });
    clearInterval(sampler);

    const download = readings.filter((r) => r.step === 'Downloading');
    const transcribing = readings.filter((r) => r.step === 'Transcribing');
    expect(Math.max(...download.map((r) => r.seconds))).toBeGreaterThanOrEqual(2);   // about 3 s of download
    expect(transcribing.length).toBeGreaterThan(0);
    expect(transcribing[0].seconds).toBe(0);                                          // its own clock, from 0
    expect(Math.max(...transcribing.map((r) => r.seconds))).toBeLessThanOrEqual(2);   // about 1.5 s, without the download
  });
}
