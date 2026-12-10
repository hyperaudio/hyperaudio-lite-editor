// #624 — a static viewer for a talk published to a PDS: reads the records
// with the editor's DOM-free reader, renders with hyperaudio-lite, no
// sign-in, no server. The repo is mocked from the serializer's own output.
import { test, expect } from '@playwright/test';

const DID = 'did:plc:abc123abc123abc123abc123';
const PDS = 'https://pds.example';
const SAMPLE = {
  words: [
    { start: 1.44, end: 2.0, text: 'Hello' },
    { start: 2.0, end: 2.3, text: 'café' },
    { start: 2.5, end: 3.0, text: 'world.' },
    { start: 4.0, end: 4.5, text: 'Second' },
    { start: 4.5, end: 5.0, text: 'paragraph.' },
  ],
  paragraphs: [{ start: 1.44, end: 3.0, speaker: 'Mark' }, { start: 4.0, end: 5.0 }],
};

async function mockRepo(page, media, captions) {
  // the serializer lives in the editor page; borrow it to build the repo
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  const exp = await page.evaluate(([d, did, media, captions]) => window.transcriptJsonToIonosphere(d, { did, rkey: '3mvi355ibkkvn', createdAt: '2026-01-01T00:00:00.000Z', title: 'Viewer talk', media, captions }), [SAMPLE, DID, media || null, captions || null]);
  await page.route('https://plc.directory/*', (route) => route.fulfill({ json: { id: DID, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] } }));
  await page.route(PDS + '/xrpc/com.atproto.repo.getRecord*', (route) => {
    const u = new URL(route.request().url());
    const r = exp.records.find((x) => x.collection === u.searchParams.get('collection') && x.rkey === u.searchParams.get('rkey'));
    if (!r) return route.fulfill({ status: 400, json: { error: 'RecordNotFound', message: 'Could not locate record' } });
    route.fulfill({ json: { uri: 'at://' + DID + '/' + r.collection + '/' + r.rkey, value: r.value } });
  });
  await page.route(PDS + '/xrpc/com.atproto.repo.listRecords*', (route) => {
    const col = new URL(route.request().url()).searchParams.get('collection');
    route.fulfill({ json: { records: exp.records.filter((x) => x.collection === col).map((x) => ({ uri: 'at://' + DID + '/' + col + '/' + x.rkey, value: x.value })) } });
  });
  await page.route('https://media.example/**', (route) => route.fulfill({ status: 404 }));
  return exp.talkUri;
}

test('renders a published talk from its URI: title, speaker, words, and the linked media', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: 'https://media.example/talk.mp3', mimeType: 'audio/mpeg' });
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  await expect(page.locator('#title')).toHaveText('Viewer talk');
  await expect(page.locator('#meta')).toContainText('Mark');
  await expect(page.locator('#meta')).toContainText('5 words · 2 paragraphs');
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)')].map((s) => s.textContent.trim())))
    .toEqual(['Hello', 'café', 'world.', 'Second', 'paragraph.']);
  expect(await page.evaluate(() => document.querySelector('#hypertranscript span.speaker').textContent.trim())).toBe('[Mark]');
  expect(await page.evaluate(() => document.getElementById('hyperplayer').src)).toBe('https://media.example/talk.mp3');
  expect(await page.evaluate(() => document.getElementById('hyperplayer').hidden)).toBe(false);
  expect(await page.evaluate(() => !!window.viewerInstance)).toBe(true);   // hyperaudio-lite is driving the transcript
  expect(await page.evaluate(() => document.getElementById('ask').hidden)).toBe(true);
});

test('a talk with no media takes ?media=, and says so without it', async ({ page }) => {
  const talkUri = await mockRepo(page, null);
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  await expect(page.locator('#title')).toHaveText('Viewer talk');
  await expect(page.locator('#status')).toContainText('links no media');
  expect(await page.evaluate(() => document.getElementById('hyperplayer').hidden)).toBe(true);

  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri) + '&media=' + encodeURIComponent('https://media.example/given.mp4'));
  await expect(page.locator('#title')).toHaveText('Viewer talk');
  expect(await page.evaluate(() => document.getElementById('hyperplayer').src)).toBe('https://media.example/given.mp4');
});

test('with no talk it asks for one; a bad URI is reported and the form stays', async ({ page }) => {
  await mockRepo(page, null);
  await page.goto('/viewer/');
  expect(await page.evaluate(() => document.getElementById('ask').hidden)).toBe(false);
  await page.fill('#ask-uri', 'at://' + DID + '/tv.ionosphere.talk/3mvi999nothere');
  await page.click('#ask-form button');
  await expect(page.locator('#status')).toHaveText(/^Could not read that talk: /);
  expect(await page.evaluate(() => document.getElementById('ask').hidden)).toBe(false);
  expect(await page.evaluate(() => new URL(location.href).searchParams.get('talk'))).toContain('3mvi999nothere');
});

// A published video played as a 54px audio bar: the editor recorded the demo
// audio's audio/mpeg for every talk. The viewer now goes by the media itself.
for (const [name, file, type, audio] of [
  ['a video recorded as audio/mpeg plays as video', '__TEST__/fixtures/video-640x360.mp4', 'video/mp4', false],
  ['audio plays as an audio bar', 'test/test.mp3', 'audio/mpeg', true],
]) {
  test(name, async ({ page }) => {
    const talkUri = await mockRepo(page, { url: 'https://media.example/talk', mimeType: 'audio/mpeg' });
    await page.route('https://media.example/talk', (route) => route.fulfill({ path: file, contentType: type }));
    await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
    const player = page.locator('#hyperplayer');
    await expect.poll(() => player.evaluate((v) => v.readyState)).toBeGreaterThan(0);
    if (audio) await expect(player).toHaveClass(/audio-only/);
    else await expect(player).not.toHaveClass(/audio-only/);
    const height = (await player.boundingBox()).height;
    if (audio) expect(height).toBeLessThanOrEqual(54);
    else expect(height).toBeGreaterThan(100);
  });
}

// #899 — captions published with the talk are shown; a talk published
// without them gets captions made from its transcript.
const PUBLISHED_VTT = 'WEBVTT\n\n00:00:01.440 --> 00:00:03.000\nHello café, edited by hand.\n';

async function trackText(page) {
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer-vtt').getAttribute('src') || '')).toMatch(/^data:text\/vtt,/);
  return page.evaluate(() => decodeURIComponent(document.getElementById('hyperplayer-vtt').getAttribute('src').split(',')[1]));
}

test('captions published with the talk are shown', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: 'https://media.example/talk' },
    [{ lang: 'fr', file: { $type: 'blob', ref: { $link: 'bafkreicaptionsfile' }, mimeType: 'text/vtt', size: PUBLISHED_VTT.length } }]);
  await page.route('https://media.example/talk', (route) => route.fulfill({ path: '__TEST__/fixtures/video-640x360.mp4', contentType: 'video/mp4' }));
  let asked = null;
  await page.route(PDS + '/xrpc/com.atproto.sync.getBlob*', (route) => {
    asked = new URL(route.request().url()).searchParams;
    route.fulfill({ body: PUBLISHED_VTT, contentType: 'text/vtt' });
  });
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  expect(await trackText(page)).toBe(PUBLISHED_VTT);
  expect([asked.get('did'), asked.get('cid')]).toEqual([DID, 'bafkreicaptionsfile']);
  expect(await page.evaluate(() => document.getElementById('hyperplayer-vtt').srclang)).toBe('fr');
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').textTracks[0].mode)).toBe('showing');
});

test('a talk published without captions gets them from its transcript', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: 'https://media.example/talk' });
  await page.route('https://media.example/talk', (route) => route.fulfill({ path: '__TEST__/fixtures/video-640x360.mp4', contentType: 'video/mp4' }));
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  const vtt = await trackText(page);
  expect(vtt).toMatch(/^WEBVTT/);
  expect(vtt).toContain('Hello café world.');
  expect(vtt).toContain('-->');
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').textTracks[0].mode)).toBe('showing');
});

test('a talk with no media link keeps its captions when viewed with ?media= (#899)', async ({ page }) => {
  const talkUri = await mockRepo(page, null,
    [{ lang: 'en', file: { $type: 'blob', ref: { $link: 'bafkreicaptionsfile' }, mimeType: 'text/vtt', size: PUBLISHED_VTT.length } }]);
  await page.route('https://media.example/given', (route) => route.fulfill({ path: '__TEST__/fixtures/video-640x360.mp4', contentType: 'video/mp4' }));
  await page.route(PDS + '/xrpc/com.atproto.sync.getBlob*', (route) => route.fulfill({ body: PUBLISHED_VTT, contentType: 'text/vtt' }));
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri) + '&media=' + encodeURIComponent('https://media.example/given'));
  expect(await trackText(page)).toBe(PUBLISHED_VTT);
});

// #901 — an HLS stream plays in the viewer, through hls.js where it runs, so
// clicking a word jumps straight to it. ?media= takes priority over the
// talk's own media.
// The fixture is 6 s of test pattern and a tone in 1 s segments, made with:
//   ffmpeg -f lavfi -i testsrc=size=160x90:rate=10:duration=6 -f lavfi -i sine=frequency=440:duration=6
//     -c:v libx264 -profile:v baseline -pix_fmt yuv420p -g 10 -keyint_min 10 -sc_threshold 0 -b:v 60k
//     -c:a aac -b:a 32k -ac 1 -f hls -hls_time 1 -hls_playlist_type vod
//     -hls_segment_filename '__TEST__/fixtures/hls-6s/seg%d.ts' __TEST__/fixtures/hls-6s/playlist.m3u8
async function serveHls(page, base) {
  await page.route(base + '/**', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const type = name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
    route.fulfill({ path: '__TEST__/fixtures/hls-6s/' + name, contentType: type, headers: { 'access-control-allow-origin': '*' } });
  });
}

test('an HLS stream plays, and a word click jumps to its time (#901)', async ({ page }) => {
  // published captions, which arrive before hls.js has loaded, as they do
  // from a real PDS
  const talkUri = await mockRepo(page, { url: 'https://media.example/stream/playlist.m3u8' },
    [{ lang: 'en', file: { $type: 'blob', ref: { $link: 'bafkreicaptionsfile' }, mimeType: 'text/vtt', size: PUBLISHED_VTT.length } }]);
  await page.route(PDS + '/xrpc/com.atproto.sync.getBlob*', (route) => route.fulfill({ body: PUBLISHED_VTT, contentType: 'text/vtt' }));
  await page.route('**/js/vendor/hls-1.6.16.js', async (route) => { await new Promise((r) => setTimeout(r, 500)); route.continue(); });
  await serveHls(page, 'https://media.example/stream');
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  const player = page.locator('#hyperplayer');
  await expect.poll(() => player.evaluate((v) => v.readyState)).toBeGreaterThan(0);
  await expect(player).not.toHaveClass(/audio-only/);
  // 'Second' starts at 4.0 s, in the fifth segment
  await page.locator('#hypertranscript span[data-m]', { hasText: 'Second' }).click();
  await expect.poll(() => player.evaluate((v) => v.currentTime), { timeout: 10000 }).toBeGreaterThanOrEqual(3.9);
  expect(await player.evaluate((v) => v.currentTime)).toBeLessThan(6);
  // and the captions load into the track and show (hls.js attaching to the
  // video had left the track in its error state, with no cues)
  expect(await trackText(page)).toContain('-->');
  await expect.poll(() => player.evaluate((v) => {
    const t = v.textTracks[0];
    return [document.getElementById('hyperplayer-vtt').readyState, t.mode, t.cues ? t.cues.length > 0 : false];
  }), { timeout: 10000 }).toEqual([2, 'showing', true]);
});

test('?media= takes priority over the talk\'s own media (#901)', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: 'https://media.example/talk.mp4' });
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri) + '&media=' + encodeURIComponent('https://media.example/better.mp4'));
  await expect(page.locator('#title')).toHaveText('Viewer talk');
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').getAttribute('src'))).toBe('https://media.example/better.mp4');
});

// #905 — a talk whose media is a file in a PDS plays the Bluesky stream for
// that file when there is one (the PDS doesn't send part of a file, so the
// file can't be sought in Chrome), and the file when there isn't.
const BLOB_DID = 'did:plc:videoowner0000000000000';
const BLOB_CID = 'bafkreivideofile';
const BLOB_URL = 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=' + BLOB_DID + '&cid=' + BLOB_CID;
const STREAM_BASE = 'https://video.cdn.bsky.app/hls/' + BLOB_DID + '/' + BLOB_CID;

test('a PDS video file with a Bluesky stream plays the stream, seeks, and keeps its captions (#905)', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: BLOB_URL },
    [{ lang: 'en', file: { $type: 'blob', ref: { $link: 'bafkreicaptionsfile' }, mimeType: 'text/vtt', size: PUBLISHED_VTT.length } }]);
  await page.route(PDS + '/xrpc/com.atproto.sync.getBlob*', (route) => {
    const cid = new URL(route.request().url()).searchParams.get('cid');
    if (cid === 'bafkreicaptionsfile') return route.fulfill({ body: PUBLISHED_VTT, contentType: 'text/vtt' });
    route.fulfill({ path: '__TEST__/fixtures/video-640x360.mp4', contentType: 'video/mp4' });
  });
  await serveHls(page, STREAM_BASE);
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  await expect.poll(() => page.evaluate(() => window.viewerMediaUrl)).toBe(STREAM_BASE + '/playlist.m3u8');
  const player = page.locator('#hyperplayer');
  await expect.poll(() => player.evaluate((v) => v.readyState)).toBeGreaterThan(0);
  await page.locator('#hypertranscript span[data-m]', { hasText: 'Second' }).click();
  await expect.poll(() => player.evaluate((v) => v.currentTime), { timeout: 10000 }).toBeGreaterThanOrEqual(3.9);
  await expect.poll(() => player.evaluate((v) => {
    const t = v.textTracks[0];
    return [t.mode, t.cues ? t.cues.length > 0 : false];
  }), { timeout: 10000 }).toEqual(['showing', true]);
});

test('a PDS file with no Bluesky stream plays the file (#905)', async ({ page }) => {
  const talkUri = await mockRepo(page, { url: BLOB_URL });
  await page.route(PDS + '/xrpc/com.atproto.sync.getBlob*', (route) => route.fulfill({ path: '__TEST__/fixtures/video-640x360.mp4', contentType: 'video/mp4' }));
  await page.route(STREAM_BASE + '/**', (route) => route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } }));
  await page.goto('/viewer/?talk=' + encodeURIComponent(talkUri));
  await expect.poll(() => page.evaluate(() => window.viewerMediaUrl)).toBe(BLOB_URL);
  await expect.poll(() => page.evaluate(() => document.getElementById('hyperplayer').getAttribute('src'))).toBe(BLOB_URL);
});
