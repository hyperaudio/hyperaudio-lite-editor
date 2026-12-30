/**
 * TinyASR file output: word times already in seconds; no speaker labels.
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 */
(function (root) {
  'use strict';
  const shared = (root && root.HyperaudioConverters) || (typeof require === 'function' ? require('./transcript-words.js') : null);
  function tinyasr(json) {
    const words = [];
    for (const w of (json && json.words) || []) {
      if (typeof w.text !== 'string' || !w.text.trim()) continue;
      if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || w.end < w.start) {
        throw new Error('TinyASR returned invalid word timings.');
      }
      // TinyASR joins TO the preceding word; the editor joins TO the next.
      if (w.join && words.length) words[words.length - 1].space = false;
      words.push({ text: w.text, start: w.start, end: w.end });
    }
    return { ...shared.transcriptFromWords(words), language: json && json.language };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { tinyasr };
  if (root) (root.HyperaudioConverters = root.HyperaudioConverters || {}).tinyasr = tinyasr;
})(typeof window !== 'undefined' ? window : null);
