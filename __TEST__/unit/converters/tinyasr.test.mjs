import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { tinyasr } = require('../../../js/converters/tinyasr.js');
const { jsonToHTML } = require('../../../js/html-json-converter.js');

test('TinyASR preserves seconds, punctuation and language without inventing speakers', () => {
  const result = tinyasr({ language: 'it', words: [
    { text: 'Ciao,', start: 0.12, end: 0.48 }, { text: 'mondo.', start: 0.6, end: 1.1 },
    { text: 'Ancora.', start: 6, end: 6.5 },
  ] });
  assert.deepEqual(result.words[0], { text: 'Ciao,', start: 0.12, end: 0.48 });
  assert.equal(result.language, 'it');
  assert.equal(result.paragraphs.length, 2);
  assert.ok(result.words.every((w) => !('speaker' in w)));
});
test('TinyASR translates preceding-word joins and ignores formatting-only tokens', () => {
  const result = tinyasr({ words: [
    { text: 'l’', start: 0, end: 0.1 }, { text: 'audio', start: 0.1, end: 0.4, join: true },
    { text: '\n\n', start: 0.4, end: 0.4 }, { text: 'finisce.', start: 0.5, end: 1 },
  ] });
  assert.equal(result.words.length, 3);
  assert.equal(result.words[0].space, false);
  assert.equal(result.words[1].space, undefined);
});
test('TinyASR rejects unusable timing instead of creating misleading clickable words', () => {
  for (const [start, end] of [[-1, 0], [1, 0], [NaN, 1], [0, Infinity], ['0', 1]]) {
    assert.throws(() => tinyasr({ words: [{ text: 'bad', start, end }] }), /timings/);
  }
  assert.deepEqual(tinyasr({ words: [] }).words, []);
  assert.deepEqual(tinyasr(null).words, []);
});

// Captured from the real pinned WASM runtime and macOS Alice's synthetic speech.
test('real Italian output preserves every timed word', () => {
  const fixture = require('../../fixtures/converters/tinyasr.json');
  const result = tinyasr(fixture);
  assert.equal(result.words.length, 26);
  const html = jsonToHTML(result);
  assert.equal((html.match(/<span[^>]*data-m=/g) || []).length, 26);
  assert.equal((html.match(/class="speaker"/g) || []).length, 0);
  assert.equal(result.words.map((w) => w.text).join(' '), 'Oggi proviamo un sistema di trascrizione locale. Le parole devono seguire la voce e restare sincronizzate con il video. Domani leggeremo insieme i risultati della prova.');
  assert.ok(result.words.every((w) => w.start >= 0 && w.end > w.start && w.end <= fixture.audioSeconds));
});
