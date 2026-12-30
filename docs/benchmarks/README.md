# TinyASR experiments (2026-12-30)

These are exploratory measurements, not general accuracy claims. The English
preview benchmark and language-switch checks ran on an Apple M1 with 8 GiB RAM.
The Italian ThinkPad measurements and estimated quality score are reported in
[issue #921](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/921).

- `tinyasr-parakeet-20261230/REPORT.md` describes the preview benchmark, its
  normalization and limitations. `manifest.json` identifies the original audio
  URL, its SHA256 and the source files used. The recorded data predates the
  expanded language catalog; its hashes intentionally identify that snapshot.
- `tinyasr-languages-20261230/` contains eight speech runs and compatibility
  checks for all 94 decoder selections. Silence checks loading and decoder
  acceptance, not recognition accuracy. The speech samples were synthesized
  original sentences, not a representative multilingual evaluation set.

Install the repository's development dependencies and Playwright browsers to
run the scripts. Use a separate output directory to preserve the recorded data.
Pass a local TinyASR checkout at revision
`c2e03f26442ab2e4b9e14c3919a85eede2f86d84`, including its model files.

```sh
node docs/benchmarks/tinyasr-parakeet-20261230/run.mjs \
  /path/to/tinyasr /path/to/HLEintroAudio.mp3 /tmp/hle-preview-results
python3 docs/benchmarks/tinyasr-parakeet-20261230/score.py /tmp/hle-preview-results

node docs/benchmarks/tinyasr-languages-20261230/check.mjs \
  /path/to/tinyasr /path/to/wav-fixtures /tmp/hle-language-results
```

The language harness expects `it.wav`, `en.wav`, `es.wav`, `fr.wav` and `de.wav`
containing speech in their named languages. Audio files are not included. The
recorded texts are in `speech.json`. Its assertions check successful switching,
nonempty word output and project-language metadata, not transcript correctness.
The preview harness uses WebKit; the language harness uses Chromium.

The preview's first-start totals are not comparable download benchmarks:
TinyASR assets are routed to a local checkout, whereas Parakeet downloads from
Hugging Face. Compare the separately recorded inference times. The recorded
WebKit run also logged project-persistence errors; it does not validate saving.
