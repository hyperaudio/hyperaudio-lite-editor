/**
 * TinyASR experimental local file/URL transcription client.
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 */
(function () {
  'use strict';
  const config = window.HyperaudioTinyASR;
  (window.HyperaudioModelStores = window.HyperaudioModelStores || []).push({
    engine: 'TinyASR', cacheName: config.cacheName,
    label: (url) => {
      const asset = String(url).replace(/\.expected-length$/, '');
      const model = config.models.find((m) => asset.endsWith('/' + m.file));
      return model ? `TinyASR · ${model.modelLabel || model.label}` : null;
    },
  });
  class TinyASRService extends HTMLElement {
    connectedCallback() {
      if (this.dataset.ready === 'true') return;
      const template = document.querySelector(this.getAttribute('templateSelector'));
      if (!template) return;
      this.innerHTML = template.innerHTML;
      template.remove();
      this.dataset.ready = 'true';
      connect(this);
    }
  }
  customElements.define('client-tinyasr-service', TinyASRService);

  function connect(modal) {
    const input = modal.querySelector('#tinyasr-file');
    const urlInput = modal.querySelector('#tinyasr-media');
    const select = modal.querySelector('#tinyasr-language');
    const submit = modal.querySelector('#tinyasr-submit-btn');
    for (const model of config.models) select.add(new Option(model.label, model.value));
    select.value = window.HyperaudioTinyASRPreferredLanguage(navigator.languages || [navigator.language]);
    // Register in the existing experimental picker after its own client has
    // populated it, before transcribe-prefs restores saved model/language choices.
    function register() {
      const container = modal.closest('client-more-languages-service');
      const models = container.querySelector('#more-languages-model');
      models.add(new Option('TinyASR · multilingual', 'tinyasr'));
      function showSelected() {
        const selected = models.value === 'tinyasr';
        container.querySelector('#more-languages-controls').hidden = selected;
        container.querySelector('#tinyasr-panel').hidden = !selected;
      }
      models.addEventListener('change', showSelected);
      showSelected();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register, { once: true });
    else register();
    let active = null;
    let worker = null;
    let workerIdleTimer = null;
    let runId = 0;
    function update() {
      const disabled = active !== null || (!input.files.length && !urlInput.value.trim());
      submit.classList.toggle('btn-disabled', disabled);
      submit.setAttribute('aria-disabled', String(disabled));
    }
    input.addEventListener('change', update);
    urlInput.addEventListener('input', update);
    update();
    const isActive = (run) => active === run;
    function paint(run) {
      if (!isActive(run) || !run.message) return;
      run.message.textContent = run.text + ' ';
      const seconds = Math.floor((Date.now() - run.stepStart) / 1000);
      const time = document.createElement('span');
      time.style.cssText = 'font-size:80%; opacity:0.55';
      time.textContent = `(${seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : ''}${seconds % 60}s)`;
      run.message.appendChild(time);
    }
    function say(run, text) {
      if (!isActive(run)) return;
      if (String(text).split('…')[0] !== String(run.text).split('…')[0]) run.stepStart = Date.now();
      run.text = text;
      paint(run);
    }
    function transcribeProgress(run) {
      if (run.tracker) say(run, `Transcribing… ${run.tracker.percent()}%`);
    }
    function finishProgress(run, output) {
      clearInterval(run.clock);
      const from = run.tracker ? run.tracker.inspect().shown : 100;
      if (from >= 100 || document.hidden) { finish(run, output); return; }
      const started = Date.now();
      const stepMs = Math.min(100, Math.floor(600 / (100 - from)));
      run.finisher = setInterval(() => {
        if (!isActive(run)) return;
        const shown = Math.min(100, from + Math.floor((Date.now() - started) / stepMs));
        say(run, `Transcribing… ${shown}%`);
        if (shown === 100) {
          clearInterval(run.finisher);
          run.finishDelay = setTimeout(() => { if (isActive(run)) finish(run, output); }, 250);
        }
      }, stepMs);
    }
    function release(run, keepWorker = false) {
      if (!isActive(run)) return;
      run.abort.abort();
      clearInterval(run.clock);
      clearInterval(run.finisher);
      clearTimeout(run.finishDelay);
      if (!keepWorker) { worker?.terminate(); worker = null; }
      active = null;
      clearTimeout(workerIdleTimer);
      if (keepWorker) {
        workerIdleTimer = setTimeout(() => {
          worker?.terminate();
          worker = null;
        }, window.TINYASR_WORKER_IDLE_MS || 10 * 60 * 1000);
      }
      update();
    }
    const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    function fail(run, error, stage) {
      if (!isActive(run)) return;
      release(run);
      if (typeof setTranscriptBusy === 'function') setTranscriptBusy(false);
      if (typeof showTranscriptNotice !== 'function') return;
      const advice = stage === 'media' ? '' : stage === 'load'
        ? (/fetch|network|download|HTTP/i.test(String(error))
          ? 'The model could not be downloaded. Check your connection and try again later.'
          : 'The model could not be loaded. Reload the page and try again.')
        : 'Reload the page and try again.';
      console.error('TinyASR error:', error);
      const detail = '<br/><span style="font-size:80%; opacity:0.7">' + escape(String(error).slice(0, 200)) + '</span>';
      showTranscriptNotice('<div class="vertically-centre"><img src="' + errorSvg + '" width="50" alt="error" style="margin: auto; display: block;"><br/><center>Sorry.<br/>Transcription failed.' + (advice ? '<br/>' + advice : '') + detail + '</center></div>');
    }
    // Same retry and length-sidecar convention as the existing local engines.
    // The page keeps cache access aligned with Settings on WebKit as well.
    async function downloadForWorker(run, request) {
      const allowed = [config.wasm, config.vad, ...config.models.map((m) => config.base + 'models/' + m.file)];
      const signal = run.abort.signal;
      const suffix = '.expected-length';
      const delay = (ms) => new Promise((resolve, reject) => {
        if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
        function abort() { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }
        signal.addEventListener('abort', abort, { once: true });
      });
      try {
        if (!allowed.includes(request.url)) throw new Error('Unknown TinyASR asset.');
        let cache = null;
        try { cache = await caches.open(config.cacheName); } catch (_) { /* storage disabled */ }
        const evict = async () => {
          if (!cache) return;
          try { await cache.delete(request.url); await cache.delete(request.url + suffix); } catch (_) { /* storage unavailable */ }
        };
        if (request.refresh || request.discard) await evict();
        if (request.discard) {
          if (isActive(run)) run.worker.postMessage({ type: 'DOWNLOAD_RESPONSE', id: request.id });
          return;
        }
        let bytes, fromCache = false;
        if (cache && !request.refresh) {
          try {
            const hit = await cache.match(request.url);
            if (hit) {
              const sidecar = await cache.match(request.url + suffix);
              const expected = (sidecar && Number(await sidecar.text())) || Number(hit.headers.get('content-length')) || null;
              bytes = await hit.arrayBuffer();
              if (!bytes.byteLength || (expected !== null && bytes.byteLength !== expected)) throw new Error('Incomplete cached model.');
              fromCache = true;
            }
          } catch (_) { bytes = null; await evict(); }
        }
        let lastError;
        for (let attempt = 0; !bytes && attempt < 5; attempt++) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          if (attempt > 0) {
            say(run, 'Retrying model download…');
            await delay(attempt * 1000);
          }
          let response;
          try { response = await fetch(request.url, { signal, cache: 'no-store' }); }
          catch (error) { if (signal.aborted) throw error; lastError = error; continue; }
          if (!response.ok) {
            lastError = new Error(`Download failed (HTTP ${response.status}): ${request.url.split('/').pop()}`);
            if (response.status >= 500 || response.status === 429) continue;
            throw lastError;
          }
          const total = Number(response.headers.get('content-length'));
          const encoded = response.headers.get('content-encoding');
          const reader = response.body.getReader();
          const chunks = [];
          let received = 0;
          say(run, 'Downloading model…');
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(value);
              received += value.byteLength;
              say(run, `Downloading model… ${total > 0 ? Math.min(100, Math.floor(received / total * 100)) + '%' : (received / 1e6).toFixed(1) + ' MB'}`);
            }
            // HTTP compression can change the delivered length. A .gz asset
            // without Content-Encoding still has an exact wire byte count.
            if (!received || ((!encoded || encoded === 'identity') && total > 0 && received !== total)) throw new Error('Model download interrupted.');
            bytes = await new Blob(chunks).arrayBuffer();
          } catch (error) {
            if (signal.aborted) throw error;
            lastError = error;
            continue;
          } finally { reader.releaseLock(); }
          if (cache) {
            try {
              await cache.delete(request.url + suffix);
              await cache.put(request.url, new Response(bytes, { headers: { 'content-length': String(received) } }));
              await cache.put(request.url + suffix, new Response(String(received)));
            } catch (_) { /* cache full; use these bytes for this run */ }
          }
        }
        if (!bytes) throw new Error(`Model download interrupted — check your connection. ${lastError?.message || ''}`);
        if (isActive(run)) run.worker.postMessage({ type: 'DOWNLOAD_RESPONSE', id: request.id, bytes, fromCache }, [bytes]);
      } catch (error) {
        if (isActive(run)) run.worker.postMessage({ type: 'DOWNLOAD_RESPONSE', id: request.id, error: error.message || String(error) });
      }
    }
    function finish(run, output) {
      if (!isActive(run)) return;
      try {
        const transcript = window.HyperaudioConverters.tinyasr(output);
        if (!transcript.words.length) throw new Error('No words were produced. Check that the recording contains speech in the selected language.');
        const html = jsonToHTML(transcript);
        const info = { ...run.info, seconds: output.seconds };
        const background = typeof window.hyperaudioTranscriptionInBackground === 'function' && window.hyperaudioTranscriptionInBackground();
        if (!background) {
          const track = document.querySelector('#hyperplayer-vtt');
          if (track) { track.label = transcript.language; track.srcLang = transcript.language; }
          const player = document.querySelector('#hyperplayer');
          if (player.currentTime !== 0) player.currentTime = 0;
        }
        if (typeof window.hyperaudioKeepTranscription === 'function' && window.hyperaudioKeepTranscription({ html, info })) { release(run, true); return; }
        document.querySelector('#hypertranscript').innerHTML = html;
        if (typeof setTranscriptionInfo === 'function') setTranscriptionInfo(info);
        if (typeof setTranscriptBusy === 'function') setTranscriptBusy(false);
        document.dispatchEvent(new CustomEvent('hyperaudioInit'));
        document.dispatchEvent(new CustomEvent('hyperaudioGenerateCaptionsFromTranscript'));
        release(run, true);
      } catch (error) { fail(run, error.message, 'transcribe'); }
    }
    async function start() {
      if (active || submit.classList.contains('btn-disabled')) return;
      const file = input.files[0];
      const mediaUrl = urlInput.value.trim();
      const model = config.models.find((m) => m.value === select.value);
      if (!model) return;
      const run = { id: ++runId, worker: null, abort: new AbortController(), stepStart: Date.now(), text: 'Decoding audio…', stage: 'media', info: {
        service: 'TinyASR (local, in your browser)', model: `TinyASR INT4 (${model.label})`,
        language: model.label, languageCode: model.languageTag || model.value, device: 'CPU',
        modelId: 'dkaraush/tinyasr/' + model.file,
        runtime: 'tinyasr-wasm', engineVersion: config.revision,
        parameters: { revision: config.revision, language: model.value, beam: config.beam, threads: 1 },
      } };
      active = run;
      clearTimeout(workerIdleTimer);
      // Keep submit enabled through this click's capture/bubble contract; the
      // dialog clears its inputs after close and update then disables it.
      document.querySelector('#transcript-editor-btn')?.click();
      const player = document.querySelector('#hyperplayer');
      if (typeof detachHls === 'function') detachHls(player);
      player.src = file ? URL.createObjectURL(file) : mediaUrl;
      document.querySelector('#transcribe-dialog')?.close?.();
      if (typeof showTranscriptNotice === 'function') showTranscriptNotice('<div class="vertically-centre"><center class="transcribing-msg">Decoding audio…</center><br/><img src="' + transcribingSvg + '" width="50" alt="transcribing" style="margin: auto; display: block;"></div>');
      run.message = document.querySelector('#hypertranscript .transcribing-msg');
      if (typeof setTranscriptBusy === 'function') setTranscriptBusy(true);
      run.clock = setInterval(() => {
        if (run.tracker && /^Transcribing…/.test(run.text)) transcribeProgress(run);
        else paint(run);
      }, 100);
      try {
        const audio = file ? await decodeToMono16k(file)
          : await readAudioFromUrl(mediaUrl, player, (p) => say(run, `Downloading audio… ${p}%`));
        if (!isActive(run)) return;
        run.stage = 'load';
        say(run, 'Preparing model…');
        if (worker === null) worker = new Worker((modal.getAttribute('workerBaseUrl') || modal.closest('client-more-languages-service')?.getAttribute('workerBaseUrl') || './') + 'js/tinyasr.worker.js?v=1.3.65', { name: 'tinyasr' });
        run.worker = worker;
        worker.onmessage = ({ data }) => {
          if (!isActive(run) || (data.runId !== undefined && data.runId !== run.id)) return;
          if (data.type === 'download') { downloadForWorker(run, data); }
          else if (data.type === 'device') {
            run.info.device = 'CPU';
            const label = modal.querySelector('#tinyasr-device');
            if (label) label.textContent = 'Running on the CPU';
          } else if (data.type === 'progress') {
            if (data.phase === 'transcribe') {
              run.stage = 'transcribe';
              if (data.detail && !run.tracker && typeof window.createTranscriptionProgressTracker === 'function') {
                run.tracker = window.createTranscriptionProgressTracker({ device: 'wasm' });
              }
              if (run.tracker && data.detail) { run.tracker.on(data.detail); transcribeProgress(run); }
              else if (!run.tracker) say(run, `Transcribing… ${data.progress == null ? '' : data.progress + '%'}`);
            } else say(run, data.phase === 'repair' ? 'Downloading model again…' : 'Preparing model…');
          } else if (data.type === 'result') finishProgress(run, data.output);
          else if (data.type === 'error') fail(run, data.message, data.stage || run.stage);
        };
        worker.onerror = (event) => { event.preventDefault(); fail(run, event.message || 'The transcription worker stopped. Try a shorter recording.', run.stage); };
        worker.onmessageerror = () => fail(run, 'Could not read the transcription worker response.', run.stage);
        worker.postMessage({ type: 'INFERENCE_REQUEST', runId: run.id, audio, language: model.value, config }, [audio.buffer]);
      } catch (error) { fail(run, error.message || 'Could not decode the recording.', run.stage); }
    }
    submit.addEventListener('click', start);
  }
})();
