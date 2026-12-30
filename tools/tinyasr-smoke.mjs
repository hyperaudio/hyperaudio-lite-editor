import { chromium, firefox, webkit } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../', import.meta.url));
const [source, italian, english, destination] = process.argv.slice(2);
if (!source || !italian || !english || !destination) throw new Error('Usage: node tools/tinyasr-smoke.mjs UPSTREAM_CHECKOUT ITALIAN_WAV ENGLISH_WAV OUTPUT_DIR');
fs.mkdirSync(destination, { recursive: true });
const server = spawn(process.execPath, ['__TEST__/static-server.mjs'], { cwd: root, env: { ...process.env, PORT: process.env.TINYASR_TEST_PORT || '4199' }, stdio: 'ignore' });
// WebKit's serviceWorkers: 'block' also prevents durable CacheStorage writes.
// Leave service workers enabled for real offline/cache verification.
const results = [];
(async () => {
  await new Promise((resolve) => setTimeout(resolve, 700));
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit }).filter(([name]) => !process.env.TINYASR_BROWSERS || process.env.TINYASR_BROWSERS.split(',').includes(name))) {
    let browser;
    try {
      browser = await engine.launch({ headless: true });
      const context = await browser.newContext({ serviceWorkers: 'allow' });
      let downloads = 0;
      await context.route('https://raw.githubusercontent.com/dkaraush/tinyasr/**', (route) => {
        downloads++;
        const rel = new URL(route.request().url()).pathname.split('/').slice(4).join('/');
        route.fulfill({ path: path.join(source, rel), headers: { 'Access-Control-Allow-Origin': '*' } });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      await page.addInitScript(() => {
        const Native = Worker;
        window.Worker = class extends Native {
          constructor(url, options) {
            super(url, options);
            if (String(url).includes('tinyasr.worker') || options?.name === 'tinyasr') this.addEventListener('message', ({ data }) => {
              if (data.type === 'result') window.__tinyReal = data.output;
              if (data.type === 'error') window.__tinyError = data.message;
            });
          }
        };
      });
      await page.goto(`http://localhost:${process.env.TINYASR_TEST_PORT || '4199'}/index.html`);
      await page.waitForSelector('#hypertranscript [data-m]');
      await page.evaluate(() => caches.delete(window.HyperaudioTinyASR.cacheName));
      await page.evaluate(() => document.getElementById('setting-experimental').click());
      for (const language of ['it', 'it', 'en', 'it']) {
        await page.evaluate((lang) => {
          window.__tinyReal = null; window.__tinyError = null;
          document.getElementById('tinyasr-language').value = lang;
        }, language);
        await page.setInputFiles('#tinyasr-file', language === 'it' ? italian : english);
        const before = downloads;
        const cachedRun = results.some((r) => r.browser === name && r.language === language);
        if (cachedRun) {
          // Offline must really be offline: a fulfilled route bypasses networking.
          await context.unroute('https://raw.githubusercontent.com/dkaraush/tinyasr/**');
          if (name === 'webkit') {
            // Playwright WebKit's offline emulation also makes local File and
            // Blob reads fail. Block model fetches only, leaving local I/O usable.
            await page.evaluate(() => {
              window.__tinyFetch = window.fetch;
              window.fetch = (url, options) => {
                if (String(url).startsWith(window.HyperaudioTinyASR.base)) throw new Error('Model network access blocked by smoke test');
                return window.__tinyFetch(url, options);
              };
            });
          } else await context.setOffline(true);
        }
        await page.evaluate(() => { document.getElementById('transcribe-modal').checked = true; document.getElementById('tinyasr-submit-btn').click(); });
        await page.waitForFunction(() => window.__tinyReal || window.__tinyError || /Transcription failed\./.test(document.getElementById('hypertranscript').textContent), null, { timeout: 90000 });
        const result = await page.evaluate(() => ({ output: window.__tinyReal, error: window.__tinyError || (/Transcription failed\./.test(document.getElementById('hypertranscript').textContent) ? document.getElementById('hypertranscript').textContent : null) }));
        if (result.error) throw new Error(result.error);
        assert.ok(result.output.words.length > 10, 'speech recognized');
        await page.waitForSelector('#hypertranscript span[data-m]');
        if (cachedRun) {
          assert.equal(downloads, before, 'offline run uses cached runtime and models');
          if (name === 'webkit') await page.evaluate(() => { window.fetch = window.__tinyFetch; });
          else await context.setOffline(false);
        }
        const cachedUrls = await page.evaluate(async () => (await (await caches.open(window.HyperaudioTinyASR.cacheName)).keys()).map((r) => r.url));
        assert.ok(cachedUrls.length >= 3, 'runtime, VAD and model are in CacheStorage');
        const record = { browser: name, language, offline: cachedRun && name !== 'webkit', modelNetworkBlocked: cachedRun, cachedUrls, downloads: downloads - before, ...result.output };
        results.push(record);
        console.log(JSON.stringify({ browser: name, language, offline: cachedRun && name !== 'webkit', modelNetworkBlocked: cachedRun, cachedFiles: cachedUrls.length, downloads: record.downloads, seconds: result.output.seconds, duration: result.output.audioSeconds, text: result.output.words.map(w => w.text).join(' ') }));
        fs.writeFileSync(path.join(destination, `tinyasr-real-${name}-${language}.json`), JSON.stringify(result.output, null, 2));
      }
      await page.screenshot({ path: path.join(destination, `tinyasr-${name}.png`), fullPage: false });
      // Optional longer synthetic input: the same supplied Italian sample repeated.
      // This checks chunk offsets and completion, not real-world accuracy.
      const repeats = Number(process.env.TINYASR_LONG_REPEATS || 0);
      if (name === 'chromium' && repeats > 1) {
        await page.evaluate((repeats) => {
          const decode = window.decodeToMono16k;
          window.__tinyRestoreDecode = decode;
          window.decodeToMono16k = async (file) => {
            const clip = await decode(file);
            const audio = new Float32Array(clip.length * repeats);
            for (let i = 0; i < repeats; i++) audio.set(clip, i * clip.length);
            return audio;
          };
          window.__tinyReal = null; window.__tinyError = null;
        }, repeats);
        await page.setInputFiles('#tinyasr-file', italian);
        await page.evaluate(() => { document.getElementById('transcribe-modal').checked = true; document.getElementById('tinyasr-submit-btn').click(); });
        await page.waitForFunction(() => window.__tinyReal || window.__tinyError || /Transcription failed\./.test(document.getElementById('hypertranscript').textContent), null, { timeout: 180000 });
        const long = await page.evaluate(() => ({ output: window.__tinyReal, error: window.__tinyError || (/Transcription failed\./.test(document.getElementById('hypertranscript').textContent) ? document.getElementById('hypertranscript').textContent : null) }));
        if (long.error) throw new Error(long.error);
        assert.ok(long.output.words.length > repeats * 10);
        assert.ok(long.output.words.at(-1).end > long.output.audioSeconds - 3);
        assert.ok(long.output.words.every((w, i, all) => Number.isFinite(w.start) && w.end >= w.start && (i === 0 || w.start >= all[i - 1].start)));
        results.push({ browser: name, kind: 'repeated-clip', repeats, ...long.output });
        console.log(JSON.stringify({ browser: name, kind: 'repeated-clip', repeats, words: long.output.words.length, seconds: long.output.seconds, duration: long.output.audioSeconds }));
        await page.waitForSelector('#hypertranscript span[data-m]');
        await page.evaluate(() => { window.decodeToMono16k = window.__tinyRestoreDecode; });
      }
      // Exercise the real VAD/recognizer with silence through the normal client.
      await page.evaluate(() => {
        window.decodeToMono16k = async () => new Float32Array(5 * 16000);
        window.__tinyReal = null; window.__tinyError = null;
      });
      await page.setInputFiles('#tinyasr-file', italian);
      await page.evaluate(() => { document.getElementById('transcribe-modal').checked = true; document.getElementById('tinyasr-submit-btn').click(); });
      await page.waitForFunction(() => window.__tinyReal || window.__tinyError || /Transcription failed\./.test(document.getElementById('hypertranscript').textContent), null, { timeout: 90000 });
      await page.waitForFunction(() => /No words were produced|Transcription failed/.test(document.getElementById('hypertranscript').textContent));
      const silent = await page.evaluate(() => ({ output: window.__tinyReal, error: window.__tinyError, text: document.getElementById('hypertranscript').textContent }));
      assert.equal(silent.error, null);
      assert.equal(silent.output.words.length, 0);
      assert.match(silent.text, /No words were produced/);
      results.push({ browser: name, kind: 'silence', ...silent.output });
      console.log(JSON.stringify({ browser: name, kind: 'silence', words: silent.output.words.length }));
      await context.close();
    } catch (error) { results.push({ browser: name, error: error.stack }); console.log(name, error.stack); }
    finally { if (browser) await browser.close(); }
  }
  fs.writeFileSync(path.join(destination, 'tinyasr-smoke-results.json'), JSON.stringify(results, null, 2));
  if (results.some((r) => r.error)) process.exitCode = 1;
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => server.kill());
