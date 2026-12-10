// #877 — the ionosphere records have no way to mark a strike, so struck
// words were published as ordinary speech, to a public repository. They are
// now left out of the download and of Publish to PDS, and the words around
// them keep their times.
import { test, expect } from '@playwright/test';

const DID = 'did:plc:abc123abc123abc123abc123';
const PDS = 'https://pds.example';

// a fake PDS, as in ionosphere-publish.spec.mjs
async function mockNetwork(page) {
  const writes = [];
  await page.route('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle*', (route) =>
    route.fulfill({ json: { did: DID } }));
  await page.route('https://plc.directory/*', (route) => route.fulfill({ json: {
    id: DID, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS + '/' }],
  } }));
  await page.route(PDS + '/xrpc/com.atproto.server.createSession', (route) =>
    route.fulfill({ json: { accessJwt: 'jwt-1', refreshJwt: 'r', did: DID, handle: 'mark.example.com' } }));
  await page.route(PDS + '/xrpc/com.atproto.repo.applyWrites', (route) => {
    writes.push(route.request().postDataJSON());
    route.fulfill({ json: { results: [] } });
  });
  // the captions file (#899)
  writes.captions = [];
  await page.route(PDS + '/xrpc/com.atproto.repo.uploadBlob', (route) => {
    writes.captions.push(route.request().postData() || '');
    route.fulfill({ json: { blob: { $type: 'blob', ref: { $link: 'bafkreicaptionsfile' }, mimeType: 'text/vtt', size: 1 } } });
  });
  return writes;
}

// strike one word, renamed so its absence can be proved
const strikeAWord = (page) => page.evaluate(() => {
  const spans = document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)');
  const span = spans[3];
  span.textContent = 'STRUCKTOKEN ';
  span.style.textDecoration = 'line-through';
  return { before: spans[2].textContent.trim(), after: spans[4].textContent.trim(), count: spans.length };
});

// the words the records carry, with their times
const wordsIn = (records) => {
  const expression = records.find((r) => r.collection === 'pub.layers.expression.expression').value;
  const temporal = records.filter((r) => r.collection === 'pub.layers.segmentation.segmentation'
    && r.value.tokenizations[0].kind === 'word-temporal')
    .flatMap((r) => r.value.tokenizations[0].tokens);
  return { text: expression.text, temporal };
};

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

test('the Ionosphere JSON download leaves struck words out (#877)', async ({ page }) => {
  const { count } = await strikeAWord(page);
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => document.querySelector('export-ionosphere').click()),
  ]);
  const chunks = [];
  for await (const c of await dl.createReadStream()) chunks.push(c);
  const json = Buffer.concat(chunks).toString('utf8');
  expect(json).not.toContain('STRUCKTOKEN');
  const { temporal } = wordsIn(JSON.parse(json).records);
  expect(temporal.length).toBe(count - 1);
});

test('Publish to PDS leaves struck words out, and the words around them keep their times (#877)', async ({ page }) => {
  const writes = await mockNetwork(page);
  const times = await page.evaluate(() => [...document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)')]
    .map((s) => Number(s.dataset.m)));
  const { before, after } = await strikeAWord(page);
  // as ⌘⇧X does, so the captions follow the strike
  await page.evaluate(() => window.hyperaudioRefreshCaptionsFromTranscript());
  await page.evaluate(() => {
    const m = document.getElementById('ionosphere-publish-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await expect(page.locator('#ionosphere-publish-modal ~ .modal, #ionosphere-publish-form').first()).toContainText('Struck words are left out.');
  await page.fill('#ionosphere-handle', 'mark.example.com');
  await page.fill('#ionosphere-app-password', 'test-test-test-test');
  await page.click('#ionosphere-publish-btn');
  await expect(page.locator('#ionosphere-publish-status')).toContainText('Published');

  const records = writes.flatMap((w) => w.writes).map((w) => ({ collection: w.collection, value: w.value }));
  expect(JSON.stringify(records)).not.toContain('STRUCKTOKEN');
  const { temporal } = wordsIn(records);
  // every word but the struck one, at its own time
  expect(temporal.map((t) => t.temporalSpan.start)).toEqual(times.filter((_, i) => i !== 3));
  // and the captions published with them leave it out too (#899)
  expect(writes.captions).toHaveLength(1);
  expect(writes.captions[0]).not.toContain('STRUCKTOKEN');
  expect(writes.captions[0]).toContain(before);
  expect(writes.captions[0]).toContain(after);
});
