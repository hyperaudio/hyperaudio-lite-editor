// #722 — every re-encoded MP4 and M4A played its audio about 40 ms late in
// Chrome, ffmpeg and VLC: the AAC encoder's priming run (2112 samples for
// Apple's encoder) was written as the start of the track. The audio track
// starts that much before zero, as an edit list every player honours, with
// roll groups for Apple's players. Since #867 mediabunny does this itself,
// and the editor's own copy of it, left in place, shifted the audio twice.
// So these tests check the files, not the editor's code: one priming before
// zero, never two, and a tone heard when it was played. Needs an AAC
// encoder, so these tests skip where there is none.
import { test, expect } from '@playwright/test';

const FIXTURE = '/__TEST__/fixtures/video-640x360.mp4';

const setup = async (page) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.evaluate((src) => { document.getElementById('hyperplayer').src = src; }, FIXTURE);
  await page.waitForFunction(() => {
    const p = document.getElementById('hyperplayer');
    return p.readyState >= 2 && p.videoWidth === 640;
  });
  await page.evaluate(() => {
    document.getElementById('hypertranscript').innerHTML =
      '<article><section><p><span data-m="0" data-d="500">one </span><span data-m="500" data-d="500">two </span></p></section></article>';
  });
  await page.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
};

const formats = (page) => page.evaluate(() => [...document.querySelectorAll('#export-format option')].map((o) => o.value));

const settle = (page, id, value) => page.evaluate(([i, v]) => {
  const el = document.getElementById(i);
  if (el.type === 'radio' || el.type === 'checkbox') el.checked = v; else el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, [id, value]);

// export, and read the audio track's first packet time back with mediabunny,
// which applies the file's edit list: a track that starts before zero has one
const firstAudioPacket = async (page, format, burn) => {
  await settle(page, 'export-format', format);
  // something that re-encodes: burned captions, or a change of speed. An
  // untouched export is a copy, and keeps the source's own edit list.
  if (burn) await settle(page, 'export-burn', true);
  else { await settle(page, 'export-adjust', true); await settle(page, 'export-speed', '1.25'); }
  const downloadPromise = page.waitForEvent('download');
  await page.click('#export-start');
  const download = await downloadPromise;
  await page.waitForFunction(() => document.getElementById('export-status').textContent.startsWith('Done'), null, { timeout: 120000 });
  const fs = await import('node:fs/promises');
  const b64 = (await fs.readFile(await download.path())).toString('base64');
  return page.evaluate(async (data) => {
    const mb = await import('mediabunny');
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    const input = new mb.Input({ source: new mb.BufferSource(bytes.buffer), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    const sampleRate = await track.getSampleRate();
    const firstTimestamp = await track.getFirstTimestamp();
    // the roll groups, by a walk of the boxes: sgpd and sbgp inside the audio track
    const dv = new DataView(bytes.buffer);
    const types = [];
    const walk = (start, end) => {
      let o = start;
      while (o + 8 <= end) {
        let size = dv.getUint32(o); if (size === 0) size = end - o;
        const t = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
        types.push(t);
        if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(t)) walk(o + 8, o + size);
        o += size;
      }
    };
    if (bytes[4] === 0x66 && bytes[5] === 0x74) walk(0, bytes.length); // an MP4 ('ftyp'), not a WebM
    return { codec: await track.getCodec(), sampleRate, timestamp: firstTimestamp,
      rollGroups: types.includes('sgpd') && types.includes('sbgp'), playable: (await track.computePacketStats()).packetCount > 0 };
  }, b64);
};

// one priming before zero: a frame or more, and never the two that the
// editor and mediabunny together used to write
const onePriming = (audio) => {
  const samples = -audio.timestamp * audio.sampleRate;
  expect(samples).toBeGreaterThanOrEqual(1024);
  expect(samples).toBeLessThanOrEqual(3072);
};

test('an MP4 with burned captions starts its audio one priming before zero, with roll groups', async ({ page }) => {
  await setup(page);
  test.skip(!(await formats(page)).includes('mp4'), 'no H.264/AAC encoder in this browser');
  const audio = await firstAudioPacket(page, 'mp4', true);
  expect(audio.codec).toBe('aac');
  onePriming(audio);
  expect(audio.rollGroups).toBe(true); // for Apple's players, which would otherwise strip the priming twice
  expect(audio.playable).toBe(true);
});

test('a re-encoded M4A export does the same', async ({ page }) => {
  await setup(page);
  test.skip(!(await formats(page)).includes('m4a'), 'no AAC encoder in this browser');
  const audio = await firstAudioPacket(page, 'm4a', false);
  onePriming(audio);
  expect(audio.rollGroups).toBe(true);
  expect(audio.playable).toBe(true);
});

test('a WebM export signals Opus\'s own delay, a few milliseconds before zero', async ({ page }) => {
  await setup(page);
  test.skip(!(await formats(page)).includes('webm'), 'no WebM encoder in this browser');
  const audio = await firstAudioPacket(page, 'webm', true);
  expect(audio.codec).toBe('opus');
  expect(audio.timestamp).toBeGreaterThanOrEqual(-0.02);
  expect(audio.timestamp).toBeLessThanOrEqual(0.001);
});

// What a listener hears: silence, then a tone from 0.5 s. Exported whole to
// M4A, a WAV is re-encoded at its own speed (#866), and the tone has to
// start at 0.5 s when Chromium decodes the file, not 44 ms either side.
const RATE = 48000;
const toneWav = () => {
  const n = Math.round(RATE * 1.5);
  const at = Math.round(RATE * 0.5);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = at; i < n; i += 1) buf.writeInt16LE(Math.round(0.8 * 32767 * Math.sin((2 * Math.PI * 1000 * i) / RATE)), 44 + i * 2);
  return buf;
};

test('a tone at 0.5 s is heard at 0.5 s in a re-encoded M4A', async ({ page }) => {
  const wav = toneWav();
  await page.route('**/__tone.wav', (route) => route.fulfill({ body: wav, contentType: 'audio/wav' }));
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.evaluate(async () => {
    const blob = await (await fetch('/__tone.wav')).blob();
    document.getElementById('hyperplayer').src = URL.createObjectURL(blob);
  });
  await page.waitForFunction(() => document.getElementById('hyperplayer').readyState >= 1);
  await page.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
  test.skip(!(await formats(page)).includes('m4a'), 'no AAC encoder in this browser');
  await settle(page, 'export-format', 'm4a');
  await settle(page, 'export-source-entire', true);
  const downloadPromise = page.waitForEvent('download');
  await page.click('#export-start');
  const download = await downloadPromise;
  await page.waitForFunction(() => document.getElementById('export-status').textContent.startsWith('Done'), null, { timeout: 120000 });
  const fs = await import('node:fs/promises');
  const b64 = (await fs.readFile(await download.path())).toString('base64');
  const onset = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    const ctx = new OfflineAudioContext(1, 48000 * 3, 48000);
    const decoded = await ctx.decodeAudioData(bytes.buffer);
    const out = decoded.getChannelData(0);
    for (let i = 0; i < out.length; i += 1) if (Math.abs(out[i]) > 0.1) return i / decoded.sampleRate;
    return null;
  }, b64);
  expect(onset).not.toBe(null);
  expect(Math.abs(onset - 0.5)).toBeLessThan(0.005);
});
