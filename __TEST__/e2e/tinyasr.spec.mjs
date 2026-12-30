import { test, expect } from '@playwright/test';
import { ladderWav } from './helpers.mjs';

const output = { language: 'it', seconds: 0.2, words: [
  { text: 'Ciao,', start: 0.12, end: 0.48 }, { text: 'mondo.', start: 0.6, end: 1.1 },
] };
async function mock(page, mode = 'result') {
  await page.addInitScript(({ output, mode }) => {
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(url, options) {
        if (!String(url).includes('tinyasr.worker') && options?.name !== 'tinyasr') { super(url, options); return; }
        const source = `onmessage = ({ data }) => { if (data.type !== 'INFERENCE_REQUEST') return; postMessage({type:'progress',phase:'transcribe',progress:50}); ${
          mode === 'download' ? `postMessage({type:'download',id:1,url:${JSON.stringify(window.HyperaudioTinyASR.wasm)}});` : mode === 'hold' ? '' : mode === 'error' ? "postMessage({type:'error',message:'Download failed (HTTP 503)'});" :
          `postMessage({type:'result',output:{...${JSON.stringify(mode === 'empty' ? { ...output, words: [] } : output)},language:data.language==='sr_latn'?'sr-Latn':data.language}});`
        } };`;
        const blob = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        super(blob, options);
        URL.revokeObjectURL(blob);
        window.__tinyWorker = this;
        window.__tinyCreated = (window.__tinyCreated || 0) + 1;
      }
      postMessage(data, transfer) {
        if (this === window.__tinyWorker && data.type === 'INFERENCE_REQUEST') window.__tinyRequest = { language: data.language, samples: data.audio.length };
        super.postMessage(data, transfer);
      }
      terminate() { if (this === window.__tinyWorker) window.__tinyTerminated = true; super.terminate(); }
    };
  }, { output, mode });
}
async function ready(page) {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(() => page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(1);
}
async function start(page) {
  await page.setInputFiles('#tinyasr-file', { name: 'tinyasr-test.wav', mimeType: 'audio/wav', buffer: ladderWav(2) });
  await page.evaluate(() => {
    document.getElementById('transcribe-modal').checked = true;
    document.getElementById('tinyasr-submit-btn').click();
  });
}

test('TinyASR is experimental and remembers the chosen language', async ({ page }) => {
  await ready(page);
  await expect(page.locator('input[aria-label="TinyASR"]')).toHaveCount(0);
  await page.evaluate(() => document.getElementById('setting-experimental').click());
  await expect(page.locator('input[aria-label="TinyASR"]')).toHaveCount(1);
  await page.selectOption('#tinyasr-language', 'no-Bokmål', { force: true });
  await page.reload();
  await expect(page.locator('#tinyasr-language')).toHaveValue('no-Bokmål');
  await page.evaluate(() => {
    document.querySelector('input[aria-label="TinyASR"]').click();
    document.getElementById('setting-experimental').click();
  });
  await expect(page.locator('input[aria-label="TinyASR"]')).toHaveCount(0);
  await expect(page.locator('input[aria-label="Parakeet"]')).toBeChecked();
});

test('TinyASR keeps clickable words, media, captions and provenance', async ({ page }) => {
  await mock(page); await ready(page); await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => window.__tinyRequest)).toEqual({ language: 'it', samples: 32000 });
  await expect(page.locator('#hypertranscript span[data-m]').first()).toHaveAttribute('data-m', '120');
  await expect.poll(() => page.evaluate(() => HyperaudioSave.getProjectLanguage())).toBe('it');
  const info = await page.evaluate(() => HyperaudioSave.getProvenance());
  expect(info.runtime).toBe('tinyasr-wasm');
  expect(info.parameters.beam).toBe(4);
  await expect.poll(() => page.evaluate(async () => (await HyperaudioSave.library.list()).map((p) => p.name))).toContain('tinyasr-test.wav');
  expect(await page.evaluate(() => window.__tinyTerminated)).not.toBe(true);
  await expect.poll(() => page.evaluate(() => decodeURIComponent(document.getElementById('hyperplayer-vtt').src))).toContain('Ciao');
});

for (const mode of ['error', 'empty']) {
  test(`TinyASR ${mode} clears busy state without saving a transcript`, async ({ page }) => {
    await mock(page, mode); await ready(page); await start(page);
    await expect(page.locator('#hypertranscript')).toContainText(mode === 'error' ? 'Download failed' : 'No words');
    await expect(page.locator('#hypertranscript')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('.recents-row-transcribing')).toHaveCount(0);
    expect(await page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(1);
  });
}

test('cancel terminates inference and a later run can start', async ({ page }) => {
  await mock(page, 'hold'); await ready(page); await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('50%');
  await page.locator('[data-tinyasr-cancel]').click();
  await expect(page.locator('#hypertranscript')).toContainText('cancelled');
  expect(await page.evaluate(() => window.__tinyTerminated)).toBe(true);
  await expect(page.locator('.recents-row-transcribing')).toHaveCount(0);
  await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('50%');
});

test('cancel during decode ignores the eventual decoded audio', async ({ page }) => {
  await mock(page, 'hold'); await ready(page);
  await page.evaluate(() => { window.decodeToMono16k = () => new Promise((resolve) => { window.__finishDecode = resolve; }); });
  await start(page);
  await page.locator('[data-tinyasr-cancel]').click();
  await page.evaluate(() => window.__finishDecode(new Float32Array(32000)));
  await expect(page.locator('#hypertranscript')).toContainText('cancelled');
  expect(await page.evaluate(() => window.__tinyRequest)).toBeUndefined();
});

test('completion in background preserves the open project and saves the result', async ({ page }) => {
  await mock(page, 'hold'); await ready(page);
  const home = await page.evaluate(() => HyperaudioSave.library.currentId());
  await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('50%');
  await page.evaluate((id) => HyperaudioSave.library.open(id), home);
  await page.waitForSelector('#hypertranscript [data-m]');
  const before = await page.locator('#hypertranscript').textContent();
  await page.evaluate((output) => window.__tinyWorker.onmessage({ data: { type: 'result', output } }), output);
  await expect.poll(() => page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(2);
  expect(await page.locator('#hypertranscript').textContent()).toBe(before);
  expect(await page.evaluate(() => HyperaudioSave.library.currentId())).toBe(home);
  await expect(page.locator('.recents-row-transcribing')).toHaveCount(0);
});

test('retranscribing with TinyASR replaces the current project instead of duplicating it', async ({ page }) => {
  await mock(page); await ready(page); await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  await expect.poll(() => page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(2);
  const id = await page.evaluate(() => HyperaudioSave.library.currentId());
  await page.evaluate((id) => HyperaudioSave.library.retranscribe(id), id);
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => HyperaudioSave.library.currentId())).toBe(id);
  expect(await page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(2);
});

test('a background error preserves the open transcript and removes the pending row', async ({ page }) => {
  await mock(page, 'hold'); await ready(page);
  const home = await page.evaluate(() => HyperaudioSave.library.currentId());
  await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('50%');
  await page.evaluate((id) => HyperaudioSave.library.open(id), home);
  await page.waitForSelector('#hypertranscript [data-m]');
  const before = await page.locator('#hypertranscript').textContent();
  await page.evaluate(() => window.__tinyWorker.onmessage({ data: { type: 'error', message: 'Network unavailable' } }));
  await expect(page.locator('.recents-row-transcribing')).toHaveCount(0);
  expect(await page.locator('#hypertranscript').textContent()).toBe(before);
  await expect(page.locator('#transcript-ready-notice')).toContainText('Network unavailable');
});

test('cancelling a model download aborts its fetch and clears the pending project', async ({ page }) => {
  await mock(page, 'download'); await ready(page);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).startsWith(window.HyperaudioTinyASR.base)) return fetch(url, options);
      window.__tinyDownloadStarted = true;
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => {
        window.__tinyDownloadAborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      }));
    };
  });
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__tinyDownloadStarted)).toBe(true);
  await page.locator('[data-tinyasr-cancel]').click();
  expect(await page.evaluate(() => window.__tinyDownloadAborted)).toBe(true);
  await expect(page.locator('.recents-row-transcribing')).toHaveCount(0);
  await expect(page.locator('#hypertranscript')).toContainText('cancelled');
});

test('a successful worker is reused, then retired after idle', async ({ page }) => {
  await page.addInitScript(() => { window.TINYASR_WORKER_IDLE_MS = 1000; });
  await mock(page); await ready(page); await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => window.__tinyCreated)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__tinyTerminated)).toBe(true);
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => window.__tinyCreated)).toBe(2);
});

test('common progress advances while a window runs and cancellation stops delayed completion', async ({ page }) => {
  await mock(page, 'hold'); await ready(page); await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('50%');
  await page.evaluate(() => window.__tinyWorker.onmessage({ data: { type: 'progress', phase: 'transcribe', detail: { stage: 'run', window: 0, windows: 1, seconds: 2 } } }));
  await expect.poll(() => page.locator('.transcribing-msg').textContent()).not.toContain('0%');
  await page.evaluate((output) => window.__tinyWorker.onmessage({ data: { type: 'result', output } }), output);
  await page.locator('[data-tinyasr-cancel]').click();
  await page.waitForTimeout(1000);
  await expect(page.locator('#hypertranscript')).toContainText('cancelled');
  expect(await page.evaluate(async () => (await HyperaudioSave.library.list()).length)).toBe(1);
});

async function assetWorker(page) {
  await page.addInitScript((output) => {
    const Native = Worker;
    window.Worker = class extends Native {
      constructor(url, options) {
        if (options?.name !== 'tinyasr') { super(url, options); return; }
        const source = `onmessage = ({ data }) => {
          if (data.type === 'INFERENCE_REQUEST') postMessage({type:'download',id:1,url:data.config.wasm});
          if (data.type === 'DOWNLOAD_RESPONSE') {
            if (data.error) postMessage({type:'error',stage:'load',message:data.error});
            else postMessage({type:'result',output:${JSON.stringify(output)}});
          }
        };`;
        super(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), options);
      }
      postMessage(data, transfer) {
        if (data.type === 'DOWNLOAD_RESPONSE') window.__assetReply = { fromCache: data.fromCache, size: data.bytes?.byteLength, error: data.error };
        super.postMessage(data, transfer);
      }
    };
  }, output);
}

test('temporary server errors retry and save the delivered length beside complete bytes', async ({ page }) => {
  await assetWorker(page); await ready(page);
  let calls = 0;
  await page.route('https://raw.githubusercontent.com/**', (route) => {
    calls++;
    return route.fulfill(calls === 1 ? { status: 503 } : { body: 'complete-model', contentType: 'application/octet-stream' });
  });
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(calls).toBe(2);
  expect(await page.evaluate(async () => {
    const c = await caches.open(HyperaudioTinyASR.cacheName);
    return (await c.match(HyperaudioTinyASR.wasm + '.expected-length')).text();
  })).toBe('14');
});

test('truncated cached bytes are replaced instead of repeatedly reaching the runtime', async ({ page }) => {
  await assetWorker(page); await ready(page);
  await page.evaluate(async () => {
    const c = await caches.open(HyperaudioTinyASR.cacheName);
    await c.put(HyperaudioTinyASR.wasm, new Response('bad'));
    await c.put(HyperaudioTinyASR.wasm + '.expected-length', new Response('14'));
  });
  await page.route('https://raw.githubusercontent.com/**', (route) => route.fulfill({ body: 'complete-model' }));
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => window.__assetReply)).toEqual({ fromCache: false, size: 14, error: undefined });
});

test('permanent download errors do not retry and use the standard error card', async ({ page }) => {
  await assetWorker(page); await ready(page);
  let calls = 0;
  await page.route('https://raw.githubusercontent.com/**', (route) => { calls++; return route.fulfill({ status: 404 }); });
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('HTTP 404');
  await expect(page.locator('#hypertranscript img[alt="error"]')).toBeVisible();
  await expect(page.locator('#hypertranscript')).toContainText('Check your connection');
  expect(calls).toBe(1);
});

test('cancellation during retry backoff makes no further download attempt', async ({ page }) => {
  await assetWorker(page); await ready(page);
  let calls = 0;
  await page.route('https://raw.githubusercontent.com/**', (route) => { calls++; return route.fulfill({ status: 503 }); });
  await start(page);
  await expect(page.locator('.transcribing-msg')).toContainText('Retrying');
  await page.locator('[data-tinyasr-cancel]').click();
  await page.waitForTimeout(1200);
  expect(calls).toBe(1);
  await expect(page.locator('#hypertranscript')).toContainText('cancelled');
});

test('Settings groups length sidecars with their model and removes shared assets with the last model', async ({ page }) => {
  await ready(page);
  const initial = await page.evaluate(async () => {
    const cfg = HyperaudioTinyASR;
    const c = await caches.open(cfg.cacheName);
    for (const url of [cfg.wasm, cfg.vad, ...['it', 'en'].map((code) => cfg.base + 'models/' + cfg.models.find((m) => m.value === code).file)]) {
      await c.put(url, new Response('bytes'));
      await c.put(url + '.expected-length', new Response('5'));
    }
    const measured = await HyperaudioSettings.measureModels();
    return { labels: measured.models.filter((m) => m.store.cacheName === cfg.cacheName).map((m) => m.label), ancillary: measured.ancillaryBytes };
  });
  expect(initial.labels).toEqual(['TinyASR · English, Russian, Ukrainian', 'TinyASR · Spanish, Italian, Portuguese']);
  expect(initial.ancillary).toBe(12);
  await page.evaluate(() => HyperaudioSettings.removeModel(HyperaudioTinyASR.cacheName, 'TinyASR · Spanish, Italian, Portuguese'));
  expect(await page.evaluate(async () => (await (await caches.open(HyperaudioTinyASR.cacheName)).keys()).length)).toBe(6);
  await page.evaluate(() => HyperaudioSettings.removeModel(HyperaudioTinyASR.cacheName, 'TinyASR · English, Russian, Ukrainian'));
  expect(await page.evaluate(() => caches.has(HyperaudioTinyASR.cacheName))).toBe(false);
});

test('an interrupted response is retried without caching the partial stream', async ({ page }) => {
  await assetWorker(page); await ready(page);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.__fetchCount = 0;
    window.fetch = (url, options) => {
      if (!String(url).startsWith(HyperaudioTinyASR.base)) return fetch(url, options);
      window.__fetchCount++;
      if (window.__fetchCount > 1) return Promise.resolve(new Response('complete-model'));
      let reads = 0;
      return Promise.resolve(new Response(new ReadableStream({
        pull(controller) {
          if (++reads === 1) controller.enqueue(new TextEncoder().encode('partial'));
          else controller.error(new Error('Connection interrupted'));
        },
      }), { headers: { 'content-length': '14' } }));
    };
  });
  await start(page);
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  expect(await page.evaluate(() => window.__fetchCount)).toBe(2);
  expect(await page.evaluate(async () => (await (await caches.open(HyperaudioTinyASR.cacheName)).match(HyperaudioTinyASR.wasm)).text())).toBe('complete-model');
});

for (const width of [1280, 390]) {
  test(`all four experimental tabs and the form fit a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await ready(page);
    await page.evaluate(() => {
      document.getElementById('setting-experimental').click();
      document.getElementById('transcribe-modal').checked = true;
      document.querySelector('input[aria-label="TinyASR"]').click();
    });
    await expect(page.locator('#tinyasr-panel')).toBeVisible();
    const sizes = await page.locator('#transcribe-modal + .modal .modal-box').evaluate((el) => {
      const box = el.getBoundingClientRect();
      return { overflow: el.scrollWidth - el.clientWidth, allInside: [...el.querySelectorAll('input[name="local_tabs"]')].every((tab) => {
        const rect = tab.getBoundingClientRect(); return rect.left >= box.left && rect.right <= box.right;
      }) };
    });
    expect(sizes.overflow).toBeLessThanOrEqual(1);
    expect(sizes.allInside).toBe(true);
  });
}


test('all experimental language choices are unique and submit their exact decoder code', async ({ page }) => {
  await mock(page); await ready(page);
  const options = await page.locator('#tinyasr-language option').evaluateAll(els => els.map(e => e.value));
  expect(options).toHaveLength(94);
  expect(new Set(options).size).toBe(94);
  expect(options).toEqual(expect.arrayContaining(['es', 'fr', 'de', 'zh-Hant', 'sr_latn', 'ar-Levantine', 'bn']));
  await page.selectOption('#tinyasr-language', 'sr_latn', { force: true });
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__tinyRequest?.language)).toBe('sr_latn');
  await expect(page.locator('#hypertranscript')).toContainText('Ciao, mondo.');
  const info = await page.evaluate(() => HyperaudioSave.getProvenance());
  expect(await page.evaluate(() => HyperaudioSave.getProjectLanguage())).toBe('sr-Latn');
  expect(info.parameters.language).toBe('sr_latn');
  expect(info.modelId).toContain('bg-sr-hr-bs-sl-mk.tzf.gz');
});
