import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

// Run the actual worker protocol and resource lifecycle with a small C-API
// stand-in. Real recognition is covered separately by tools/tinyasr-smoke.mjs.
const source = fs.readFileSync(new URL('../../js/tinyasr.worker.js', import.meta.url), 'utf8');
function harness(corrupt = null) {
  const config = { revision: 'test', wasm: 'wasm', vad: 'vad', base: '/', beam: 4,
    models: [{ value: 'it', file: 'it.gz' }, { value: 'es', file: 'it.gz' }, { value: 'en', file: 'en.gz' }, { value: 'sr_latn', languageTag: 'sr-Latn', file: 'en.gz' }] };
  const bytes = (s) => new TextEncoder().encode(s);
  const assets = new Map([['wasm', bytes('WASM')], ['vad', gzipSync(bytes('vad'))], ['/models/it.gz', gzipSync(bytes('it'))], ['/models/en.gz', gzipSync(bytes('en'))]]);
  const cache = new Map();
  if (corrupt) cache.set(corrupt.url, { bytes: corrupt.bytes, fromCache: corrupt.fromCache });
  const stats = { instantiate: 0, loads: 0, freed: 0, filesFreed: 0, peakModels: 0, languages: [] };
  const live = new Set(), messages = [], timers = new Map();
  let nextTimer = 0, nextPtr = 4096, nextModel = 100, nextFile = 200;
  const files = new Map();
  const memory = new WebAssembly.Memory({ initial: 128 });
  const write = (p, value) => new Uint8Array(memory.buffer).set(bytes(value + '\0'), p);
  const x = {
    memory,
    tinyasr_version: () => 10,
    tinyasr_alloc: (n) => { const p = nextPtr; nextPtr += Math.ceil(n / 16) * 16; return p; },
    tinyasr_dealloc: () => {},
    tinyasr_load: (a, n, v, vn, err) => {
      stats.loads++;
      if (new Uint8Array(memory.buffer, a, n)[0] === 33) { write(err, 'Wrong model format'); return 0; }
      const p = ++nextModel; live.add(p); stats.peakModels = Math.max(stats.peakModels, live.size); return p;
    },
    tinyasr_free: (p) => { assert.ok(live.delete(p), 'model freed exactly once'); stats.freed++; },
    tinyasr_file_new: (model, lang) => { const bytes = new Uint8Array(memory.buffer); stats.languages.push(new TextDecoder().decode(bytes.subarray(lang, bytes.indexOf(0, lang)))); const p = ++nextFile; files.set(p, { done: false, drained: false }); return p; },
    tinyasr_file_push: () => {},
    tinyasr_file_finish: (p) => { files.get(p).done = true; },
    tinyasr_file_next: (p) => {
      const f = files.get(p);
      if (!f.done || f.drained) return 0;
      f.drained = true;
      const address = x.tinyasr_alloc(256);
      write(address, JSON.stringify([{ text: 'Hello.', start: 0, end: 0.3 }])); return address;
    },
    tinyasr_file_free: (p) => { assert.ok(files.delete(p)); stats.filesFreed++; },
  };
  let context;
  context = vm.createContext({
    self: {}, Float32Array, Uint8Array, TextEncoder, TextDecoder, Blob, Response, DecompressionStream, performance,
    WebAssembly: { validate: (a) => new Uint8Array(a)[0] === 87,
      instantiate: async () => { stats.instantiate++; return { instance: { exports: x } }; } },
    setTimeout: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    postMessage: (data) => {
      messages.push(data);
      if (data.type !== 'download') return;
      let asset;
      if (data.discard) { cache.delete(data.url); asset = {}; }
      else {
        asset = !data.refresh && cache.get(data.url);
        if (!asset) { asset = { bytes: assets.get(data.url), fromCache: false }; cache.set(data.url, { ...asset, fromCache: true }); }
      }
      queueMicrotask(() => context.self.onmessage({ data: { type: 'DOWNLOAD_RESPONSE', id: data.id, ...asset } }));
    },
  });
  vm.runInContext(source, context);
  let id = 0;
  return {
    stats, messages, live,
    run: (language = 'it', samples = 16000) => context.self.onmessage({ data: { type: 'INFERENCE_REQUEST', config, runId: ++id, language, audio: new Float32Array(samples) } }),
    idle: () => {
      const [id, timer] = [...timers].find(([, timer]) => timer.ms === 120000);
      timers.delete(id); timer.fn();
    },
  };
}

test('warm runs reuse the model; switching releases it before loading another', async () => {
  const h = harness();
  await h.run(); await h.run();
  assert.equal(h.stats.instantiate, 1);
  assert.equal(h.stats.loads, 1);
  assert.equal(h.messages.filter((m) => m.type === 'download').length, 3);
  assert.equal(h.stats.filesFreed, 2);
  await h.run('en');
  assert.equal(h.stats.loads, 2);
  assert.equal(h.stats.freed, 1);
  assert.equal(h.stats.peakModels, 1);
});
test('two idle minutes release the model; the next run reuses WASM and rebuilds from cached assets', async () => {
  const h = harness(); await h.run(); h.idle();
  assert.equal(h.live.size, 0);
  await h.run();
  assert.equal(h.stats.instantiate, 1);
  assert.equal(h.stats.loads, 2);
});
test('window progress covers the final flush and carries the current request identity', async () => {
  const h = harness(); await h.run('it', 160001);
  const events = h.messages.filter((m) => m.type === 'progress' && m.phase === 'transcribe');
  assert.equal(events.length, 6);
  assert.deepEqual(events.filter((m) => m.detail.stage === 'run').map((m) => m.detail.window), [0, 1, 2]);
  assert.ok(events.every((m) => m.runId === 1));
  assert.equal(h.messages.at(-1).type, 'result');
  assert.equal(h.messages.at(-1).output.words.length, 1);
});
test('damaged cached gzip is evicted and downloaded once before recognition', async () => {
  const h = harness({ url: '/models/it.gz', bytes: new Uint8Array([0, 1, 2]), fromCache: true });
  await h.run();
  assert.equal(h.messages.at(-1).type, 'result');
  assert.equal(h.messages.filter((m) => m.type === 'download' && m.url === '/models/it.gz' && m.refresh).length, 1);
  assert.ok(h.messages.some((m) => m.type === 'download' && m.discard));
});
test('a cached model with valid gzip but invalid model data gets one clean reload', async () => {
  const h = harness({ url: '/models/it.gz', bytes: gzipSync('!wrong model'), fromCache: true });
  await h.run();
  assert.equal(h.stats.loads, 2);
  assert.equal(h.messages.at(-1).type, 'result');
});
test('invalid fresh assets fail in the load stage without an infinite repair loop', async () => {
  const h = harness({ url: '/models/it.gz', bytes: new Uint8Array([0]), fromCache: false });
  await h.run();
  assert.equal(h.messages.at(-1).type, 'error');
  assert.equal(h.messages.at(-1).stage, 'load');
  assert.equal(h.messages.filter((m) => m.type === 'download' && m.refresh).length, 0);
  assert.equal(h.live.size, 0);
});


test('same-model language switches reuse weights but start a decoder with the new language each time', async () => {
  const h = harness();
  for (const language of ['it', 'es', 'it', 'en', 'es']) await h.run(language);
  assert.deepEqual(h.stats.languages, ['it', 'es', 'it', 'en', 'es']);
  assert.equal(h.stats.loads, 3);
  assert.equal(h.stats.freed, 2);
  assert.equal(h.stats.peakModels, 1);
  assert.equal(h.stats.filesFreed, 5);
  assert.equal(h.messages.filter(m => m.type === 'result').length, 5);
});
test('decoder variants retain native codes while output uses a language tag', async () => {
  const h = harness(); await h.run('sr_latn');
  assert.deepEqual(h.stats.languages, ['sr_latn']);
  assert.equal(h.messages.at(-1).output.language, 'sr-Latn');
});
test('an unsupported language fails before loading any model', async () => {
  const h = harness(); await h.run('unsupported');
  assert.equal(h.stats.loads, 0);
  assert.equal(h.messages.at(-1).type, 'error');
  assert.match(h.messages.at(-1).message, /supported TinyASR language/);
});
