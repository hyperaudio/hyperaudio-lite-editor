/**
 * TinyASR file recognition through its C/WASM API. Audio never leaves this worker.
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 */
// The page owns downloads and CacheStorage, shared with Settings. No imports
// or network requests run here: only immutable assets and PCM cross the boundary.
let config;
let running = false;
let requestId = 0;
let stage = 'load';
let runtime = null;       // { revision, x }; WASM memory is returned at worker retirement
let loaded = null;        // one native model, released after two idle minutes
let idleTimer = null;
const IDLE_RELEASE_MS = 2 * 60 * 1000;
const send = (data) => postMessage({ ...data, runId: requestId });
const report = (phase, progress, detail) => send({ type: 'progress', phase, progress, detail });

let downloadId = 0;
const downloads = new Map();
function download(url, options = {}) {
  return new Promise((resolve, reject) => {
    const id = ++downloadId;
    downloads.set(id, { resolve, reject });
    send({ type: 'download', id, url, ...options });
  });
}
const discard = (url) => download(url, { discard: true });

// A cached byte stream may have the right length but still be damaged. Only
// cached failures trigger a single clean download; fresh invalid files fail
// normally and are evicted so they cannot poison the next run.
async function readAsset(url, decode, refresh = false) {
  let asset = await download(url, { refresh });
  try { return { value: await decode(asset.bytes), fromCache: asset.fromCache }; }
  catch (error) {
    await discard(url);
    if (!asset.fromCache) throw error;
    report('repair', null);
    asset = await download(url, { refresh: true });
    try { return { value: await decode(asset.bytes), fromCache: false }; }
    catch (retryError) { await discard(url); throw retryError; }
  }
}
const unzip = async (bytes) => new Uint8Array(await new Response(
  new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

function releaseModel() {
  if (loaded) runtime.x.tinyasr_free(loaded.pointer);
  loaded = null;
}
function releaseLater() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(releaseModel, IDLE_RELEASE_MS);
}
async function ensureRuntime() {
  if (runtime && runtime.revision === config.revision) return runtime.x;
  releaseModel();
  runtime = null;
  const { value: x } = await readAsset(config.wasm, async (bytes) => {
    if (!WebAssembly.validate(bytes)) throw new Error('TinyASR needs a browser with WebAssembly SIMD support.');
    const { instance } = await WebAssembly.instantiate(bytes, { env: { now: () => performance.now() / 1000 } });
    if (instance.exports.tinyasr_version() !== 10) throw new Error('Unexpected TinyASR runtime version.');
    return instance.exports;
  });
  runtime = { x, revision: config.revision };
  return x;
}
function memory() { return new Uint8Array(runtime.x.memory.buffer); }
function string(p) {
  if (!p) return '';
  const bytes = memory();
  const end = bytes.indexOf(0, p);
  if (end < 0) throw new Error('Invalid TinyASR response.');
  return new TextDecoder().decode(bytes.subarray(p, end));
}
function alloc(n) {
  const p = runtime.x.tinyasr_alloc(n);
  if (!p) throw new Error('Not enough memory for TinyASR.');
  return p;
}
function put(bytes) { const p = alloc(bytes.length); memory().set(bytes, p); return p; }

async function ensureModel(model) {
  const x = await ensureRuntime();
  if (loaded && loaded.file === model.file) return loaded.pointer;
  releaseModel();                  // switching language never holds both models
  const url = config.base + 'models/' + model.file;
  for (let attempt = 0; attempt < 2; attempt++) {
    const asr = await readAsset(url, unzip, attempt > 0);
    const vad = await readAsset(config.vad, unzip, attempt > 0);
    report('prepare', null);
    let a = 0, v = 0, err = 0;
    let reason;
    try {
      a = put(asr.value); v = put(vad.value); err = alloc(512); memory()[err] = 0;
      const pointer = x.tinyasr_load(a, asr.value.length, v, vad.value.length, err, 512);
      if (pointer) { loaded = { file: model.file, pointer }; return pointer; }
      reason = string(err) || 'Could not load TinyASR.';
    } finally {
      if (a) x.tinyasr_dealloc(a, asr.value.length);
      if (v) x.tinyasr_dealloc(v, vad.value.length);
      if (err) x.tinyasr_dealloc(err, 512);
    }
    await discard(url); await discard(config.vad);
    if (attempt > 0 || (!asr.fromCache && !vad.fromCache)) throw new Error(reason);
    report('repair', null);
  }
}

async function run(audio, language) {
  const model = config.models.find((m) => m.value === language);
  if (!model) throw new Error('Choose a supported TinyASR language.');
  if (!(audio instanceof Float32Array) || !audio.length) throw new Error('No audio samples to transcribe.');
  const modelPtr = await ensureModel(model);
  const x = runtime.x;
  send({ type: 'device', device: 'wasm' });
  let lang = 0, err = 0, file = 0, pcm = 0;
  const langBytes = new TextEncoder().encode(language + '\0');
  const chunkSize = 80000;
  try {
    lang = put(langBytes); err = alloc(512); memory()[err] = 0;
    file = x.tinyasr_file_new(modelPtr, lang, config.beam, err, 512);
    if (!file) throw new Error(string(err) || 'Could not start TinyASR.');
    pcm = alloc(chunkSize * 4);
    const words = [];
    const started = performance.now();
    stage = 'transcribe';
    const windows = Math.ceil(audio.length / chunkSize);
    const drain = () => {
      for (let p; (p = x.tinyasr_file_next(file));) {
        for (const word of JSON.parse(string(p))) words.push(word);
      }
    };
    for (let off = 0, window = 0; off < audio.length; off += chunkSize, window++) {
      const chunk = audio.subarray(off, off + chunkSize);
      const begin = performance.now();
      report('transcribe', null, { window, windows, stage: 'run', seconds: chunk.length / 16000 });
      // WASM can grow on every call: never retain a typed view across calls.
      new Float32Array(x.memory.buffer, pcm, chunk.length).set(chunk);
      x.tinyasr_file_push(file, pcm, chunk.length);
      drain();
      // Include the final flush in the last window: progress must not reach
      // 100 while the recognizer still has its final pass to do.
      if (window === windows - 1) { x.tinyasr_file_finish(file); drain(); }
      report('transcribe', null, { stage: 'done', runMs: performance.now() - begin });
    }
    return { words, language: model.languageTag || language, seconds: (performance.now() - started) / 1000, audioSeconds: audio.length / 16000 };
  } finally {
    if (file) x.tinyasr_file_free(file);
    if (pcm) x.tinyasr_dealloc(pcm, chunkSize * 4);
    if (lang) x.tinyasr_dealloc(lang, langBytes.length);
    if (err) x.tinyasr_dealloc(err, 512);
  }
}
self.onmessage = async ({ data }) => {
  if (data.type === 'DOWNLOAD_RESPONSE') {
    const pending = downloads.get(data.id);
    if (!pending) return;
    downloads.delete(data.id);
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve({ bytes: data.bytes, fromCache: !!data.fromCache });
    return;
  }
  if (data.type !== 'INFERENCE_REQUEST' || running) return;
  clearTimeout(idleTimer);
  running = true;
  requestId = data.runId;
  config = data.config;
  stage = 'load';
  try {
    const output = await run(data.audio, data.language);
    send({ type: 'result', output });
  } catch (error) {
    releaseModel();
    send({ type: 'error', stage, message: error.message || String(error) });
  } finally { running = false; releaseLater(); }
};
