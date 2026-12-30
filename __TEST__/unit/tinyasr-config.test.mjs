import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const root = {};
vm.runInNewContext(fs.readFileSync(new URL('../../js/tinyasr-config.js', import.meta.url), 'utf8'), { self: root, Intl });
const choose = root.HyperaudioTinyASRPreferredLanguage;

test('browser order, exact matches and regional language fallbacks', () => {
  assert.equal(choose(['fr-CA', 'en-US']), 'fr');
  assert.equal(choose(['xx', 'it-IT', 'en']), 'it');
  assert.equal(choose(['pt-BR']), 'pt');
  assert.equal(choose(['ar-EG']), 'ar-EG');
  assert.equal(choose(['ar']), 'ar');
  assert.equal(choose(['no-NO']), 'no-Bokmål');
});
test('script preferences keep the appropriate decoder variant', () => {
  assert.equal(choose(['zh-TW']), 'zh-Hant');
  assert.equal(choose(['zh-CN']), 'zh-Hans');
  assert.equal(choose(['sr-Latn-RS']), 'sr_latn');
  assert.equal(choose(['sr-RS']), 'sr');
  assert.equal(choose(['uz-Cyrl-UZ']), 'uz-Cyrl');
  assert.equal(choose(['ja-Hira']), 'ja-Hira');
});
test('missing, malformed and unsupported preferences fall back to English', () => {
  assert.equal(choose([]), 'en');
  assert.equal(choose(undefined), 'en');
  assert.equal(choose(['bad_tag', 'xx', null]), 'en');
});
test('the worker manifest remains structured-cloneable', () => {
  const manifest = structuredClone(root.HyperaudioTinyASR);
  assert.equal(manifest.models.length, 94);
  assert.equal(new Set(manifest.models.map(m => m.value)).size, 94);
});
