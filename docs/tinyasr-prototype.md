# TinyASR (experimental)

Enable **Settings → Application → Experimental features**, open **Transcribe → Local → More languages**, and choose **TinyASR · multilingual**. Select the recording's language, then a file or a CORS-enabled media URL.

The initial language follows `navigator.languages`, including regional and script variants where supported, with English as the fallback. A previously selected language takes precedence. The pinned catalog offers 94 language, dialect and script choices across 37 model packs. Availability is experimental, not a guarantee of accuracy in every language.

## Implementation

- A separate client, worker, model manifest and pure converter reuse the editor's normal progress, background transcription, provenance, captions and Retranscribe flows. The More languages picker switches between independent clients.
- Standard SIMD WebAssembly runs on one CPU thread with beam 4. No API key, WebGPU or cross-origin isolation is needed; audio stays in the browser.
- Runtime and models are pinned to upstream revision `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (C API version 10). Only the selected model, runtime and Silero VAD are downloaded. The page owns CacheStorage so inference and Settings share the same model inventory.
- Downloads retry transient failures; byte-length sidecars detect truncated cache entries. Invalid cached assets are evicted and retried once. Settings groups languages sharing a model pack into one removable entry.
- The worker reuses a loaded model, frees it before switching packs, releases models after two idle minutes and retires after ten idle minutes. Each run creates a decoder for the selected language. Upstream-specific decoder codes are mapped to language tags in captions and project metadata.
- Word times remain in seconds. The converter validates timings and maps TinyASR's join-to-previous flag to the editor's spacing convention. Speaker labels are not invented.

## Limits

No speaker diarization or automatic language detection. Audio is decoded in full before recognition, so memory grows with duration. Short word durations (including 40 ms) come from the upstream recognizer and are preserved; editing boundaries and language accuracy need broader validation. Firefox was slower in initial smoke tests. Real Safari remains to be validated; Playwright WebKit is not a substitute.

Benchmark summaries and discussion are in [issue #921](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/921). The cancellation UI is deferred to a separate change shared with other engines.

## Licensing

[TinyASR source, runtime and models](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84) are Apache-2.0; upstream attributes the VAD to Silero VAD (MIT). This integration uses the editor's AGPL-3.0-only license. Model and WASM binaries are downloaded from the pinned upstream URLs, not committed to this repository.
