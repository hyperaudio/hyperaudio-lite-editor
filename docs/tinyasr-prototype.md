# TinyASR prototype

Enable **Settings → Application → Experimental features**, open **Transcribe → Local → TinyASR**, choose the recording’s language or script variant, then select a file (or a CORS-enabled media URL) and transcribe. The result uses the editor's normal clickable words, captions, project library and Retranscribe flow.

This is an experimental engine in the **1.3.65 unreleased** working tree. It does not replace Whisper/Parakeet.

## Implementation

- Runtime and models are pinned to tinyasr commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (C API version 10), in `js/tinyasr-config.js`.
- Standard SIMD WebAssembly, one Worker/one CPU thread, file API with beam 4. No WebGPU, SharedArrayBuffer, COOP/COEP, API key or audio upload.
- All 94 distinct language/dialect/script selections from the pinned upstream web catalog are exposed, with 37 model files. Bengali uses the dedicated model. Availability is experimental, not a claim that every language has been quality-tested. Decoder codes are preserved; nonstandard codes are mapped to language tags for captions and project metadata.
- Italian uses `en-es-it-pt.tzf.gz`; English uses `en-ru-uk.tzf.gz`. One language is selected per run. Language detection, live microphone streaming, speaker diarization and tinypar are not included.
- The first use downloads the runtime, Silero VAD and the selected compressed model from the pinned public GitHub URLs. Complete downloads are cached under `tinyasr-models-v1`, visible in Settings → Downloaded models. A full/disabled cache does not block recognition. The page owns downloads and CacheStorage so Settings and inference share the same store (including WebKit); cached models and runtime work without another download; the editor's service worker precaches the new client/config/converter/worker scripts.
- Cancellation aborts an in-flight model download and terminates the inference Worker. A cancellation during shared audio decoding ignores its eventual result; the shared decoder itself is not interruptible. After success, the worker and native model are reused. The model is freed after two idle minutes, and the worker is terminated after ten idle minutes, matching the existing local engines. Switching model frees the previous one before loading the next. Errors and cancellation terminate the worker immediately.
- Downloads use the existing five-attempt retry convention (network/stream failures, HTTP 429 and 5xx), abortable backoff, and `.expected-length` sidecars. Truncated cache entries are evicted before use. A cached runtime/model that fails validation is evicted and downloaded once; invalid fresh files fail and are removed instead of causing an endless repair loop. Runtime and VAD are ancillary assets in Settings, removed with the last language model.
- Progress uses `createTranscriptionProgressTracker`, with one opaque window per five-second input chunk and the final flush included in the last window. The common spinner, per-step elapsed clock and error card follow the other engines. Cancellation also clears pending progress completion timers.
- Audio is decoded by the existing editor helper into a complete mono 16 kHz Float32Array. The recognizer is fed five-second chunks, but **overall audio memory is still proportional to recording length**. Do not equate the library's small streaming window with the editor's total memory use.
- Word times stay in seconds and use the shared converter/paragraph renderer. No speakers are invented; malformed times fail instead of generating misleading clickable words. The optional TinyASR `join` flag applies to the preceding word; the converter reverses that relationship for the editor's `space: false` flag.

## Upstream and licensing

Source, runtime and ASR model files: [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84), [Apache-2.0 license](https://github.com/dkaraush/tinyasr/blob/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/LICENSE). Its README attributes the voice activity detector to [Silero VAD](https://github.com/snakers4/silero-vad), MIT. This integration is original editor code under AGPL-3.0-only. No model or WASM binary is committed here; users download the original pinned artifacts.

## Verification

```sh
npm run test:unit
npx playwright test __TEST__/e2e/tinyasr.spec.mjs __TEST__/e2e/more-languages.spec.mjs
```

The browser specs mock the Worker to exercise experimental gating, preference persistence, the transcript/media/provenance/captions contract, errors, empty results, cancellation during decoding/inference, and background completion. They do not measure recognition accuracy.

For real inference, provide a checkout of the pinned upstream revision and two short mono 16 kHz WAV speech fixtures:

```sh
node tools/tinyasr-smoke.mjs /path/to/tinyasr /path/to/italian.wav /path/to/english.wav /tmp/tinyasr-results
```

This launches the installed Playwright Chromium, Firefox and WebKit engines. Where Playwright intercepts them, WASM/model downloads are fulfilled with identical local upstream artifacts; otherwise the pinned upstream URLs are fetched directly. It runs Italian twice to exercise the warm model, English to switch models, then Italian again with network access blocked to check cache reuse, and records raw output and timings. It is an opt-in smoke check, not an accuracy benchmark. WebKit here is Playwright WebKit, not Safari.

## Initial results (2026-12-30)

Apple M1, installed Playwright engines, headless, standard SIMD/one thread/beam 4. Input: original test sentences synthesized locally with macOS Alice (Italian, 9.53 s) and Daniel (English, 9.21 s), mono 16 kHz. Times below are recognition only, excluding decoding, model download and loading; these are smoke measurements, not controlled comparative benchmarks.

| Engine | Italian | English | Second Italian run |
| --- | ---: | ---: | --- |
| Chromium | 0.79 s | 0.74 s | No model/runtime downloads |
| Firefox | 15.52 s | 16.05 s | No model/runtime downloads |
| Playwright WebKit | 0.87 s | 0.83 s | No model/runtime downloads |

Both short sentences were recognized as supplied in all three engines. Firefox is much slower with this baseline build; no Firefox-specific tuning has been attempted. Playwright's `serviceWorkers: 'block'` setting also prevents durable CacheStorage writes in WebKit, so the real smoke tool leaves service workers enabled. Mocked contract tests still block them as the editor's test suite normally does.

A Chromium run repeating the Italian clip 32 times (304.95 s) returned 832 words in 15.44 s. Word starts remained ordered and the last word reached the final seconds of the audio. Five seconds of silence returned no words and the client showed its no-speech error instead of saving an empty transcript. This does not measure peak memory, spontaneous speech quality or overlapping speakers. Some returned word durations are only 40 ms, reinforcing the need to assess actual cut boundaries before relying on them for editing.

Alignment validation: **262 unit tests and 41 targeted browser tests passed** (20 TinyASR cases plus Retranscribe, experimental features and service-worker regressions). The new cases cover idle reuse/retirement, timed progress completion cancellation, temporary/permanent HTTP failures, interrupted responses, truncated cache entries, Settings cleanup and 390/1280 px dialog layouts. Worker unit tests cover model disposal and cached gzip/model repair. These were the initial targeted checks; see the final pre-PR validation below.

The optional longer check is reproducible with:

```sh
TINYASR_BROWSERS=chromium TINYASR_LONG_REPEATS=32 node tools/tinyasr-smoke.mjs /path/to/tinyasr /path/to/italian.wav /path/to/english.wav /tmp/tinyasr-long-results
```

## Before promoting the engine

- Compare against Whisper and Parakeet on the same real recordings, including noise, accents and overlapping speakers.
- Manually assess word boundary accuracy for media cuts; matching words alone does not establish accurate timing.
- Measure peak browser memory and throughput on long recordings and target hardware.
- Test real Safari and direct cold-network downloads on supported browsers.
- Version stamps, the service-worker cache and per-file cache-busts now use **1.3.65** with an empty release date, following the first-change/unreleased convention. The experimental dialog screenshot is updated; its scoped stylesheet fits the fourth tab without changing the default dialog.

### WebKit offline test limitation

Playwright WebKit's `setOffline(true)` also breaks local File.arrayBuffer(), the existing audio decoder and Blob fetches, reproduced without TinyASR. The smoke tool therefore blocks model downloads at the page's fetch boundary for WebKit while leaving local I/O usable; Chromium and Firefox use actual offline emulation. Cache entries are checked from the page (the same view as Settings). Real Safari offline operation is still unverified.

## Scope of the alignment

Engine logic stays in the TinyASR client, worker, converter and manifest. `css/tinyasr.css` applies only while the experimental TinyASR radio is present. The shared editor/project/preferences changes remain input registrations; no editing, project schema, audio decoder or other engine code was changed. The previous transferable snapshot remains unchanged; the aligned snapshot uses a distinct archive filename in [the ThinkPad instructions](tinyasr-thinkpad.md).

## Expanded language catalog and switching (2026-12-30)

The manifest now exposes all 94 unique language/dialect/script choices in the pinned upstream web catalog, using 37 distinct packs and the dedicated Bengali model. Shared packs have one combined Settings label. Language selection stays manual; mixed-language recordings and automatic detection are not validated.

Validation after expansion: 265 unit tests and 21 targeted TinyASR browser tests pass. Real Chromium speech runs passed Italian → Spanish → Italian → English → French → German → French → Italian, exercising same-pack changes, cross-pack changes and returning to cached packs. Synthetic French and German speech still produced recognition errors; successful switching is not an accuracy guarantee. All 94 selections accepted their decoder codes with the real WASM and model on one second of silence, which validates compatibility only. Outputs and the local test harness are in `docs/benchmarks/tinyasr-languages-20261230/`; pass the upstream checkout, a directory containing it/en/es/fr/de.wav, and a separate output directory to check.mjs. Existing transfer archives were not modified.


## Final pre-PR validation

`npm test` completed the full test inventory: 265 unit tests passed; the browser run reported 929 passed, one skipped, and two failures from fixed lists that did not yet include TinyASR's URL input and model-cache registration. Those expectations were updated without weakening the assertions. Both affected spec files were rerun: all 12 tests passed. No unresolved failures remain from this run. `git diff --check` and benchmark-script syntax checks passed; the screenshot was refreshed after expanding the catalog. This does not replace real Safari or broader language-quality validation.
