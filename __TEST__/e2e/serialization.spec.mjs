// Canonical export serialization: the HTML / interactive-transcript exports
// must emit clean, consistently formatted markup — one span per line, two-space
// indents, data-m before data-d, speaker class kept, runtime noise dropped —
// instead of raw contenteditable innerHTML.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

test('serializeTranscriptHtml emits canonical one-span-per-line markup', async ({ page }) => {
  const html = await page.evaluate(() =>
    window.serializeTranscriptHtml(document.querySelector('#hypertranscript')));
  const lines = html.split('\n');

  expect(lines[0]).toBe('<article>');
  expect(lines[1]).toBe('  <section>');
  expect(lines[2]).toBe('    <p>');
  expect(lines[lines.length - 2]).toBe('  </section>');
  expect(lines[lines.length - 1]).toBe('</article>');

  const spanLines = lines.filter((l) => l.includes('<span'));
  expect(spanLines.length).toBeGreaterThan(50);
  for (const l of spanLines) {
    expect(l).toMatch(/^      <span data-m="\d+"( data-d="\d+")?/);   // 6-space indent, m before d
    expect((l.match(/<span/g) || []).length).toBe(1);                 // one span per line
    expect(l).not.toMatch(/class="(?!speaker)/);                      // no runtime classes
  }
  // the speaker label keeps its semantic class, after data-m/data-d
  expect(html).toMatch(/<span data-m="\d+" data-d="0" class="speaker">\[\w+\] <\/span>/);
});

test('the HTML download reflects canonical serialization after the sanitise tick', async ({ page }) => {
  await page.evaluate(() => {
    document.querySelector('#hypertranscript').focus();
    document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  });
  await page.waitForTimeout(1400); // past the 1s debounce
  // the link is built when it is about to be followed (#734)
  const href = await page.evaluate(() => {
    const link = document.querySelector('#download-html');
    link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    return decodeURIComponent(link.getAttribute('href').replace('data:text/html,', ''));
  });
  expect(href.split('\n')[0]).toBe('<article>');
  expect(href).toMatch(/\n      <span data-m="\d+" data-d="\d+">/);
  expect(href).not.toMatch(/class="unread"|class="read"/);
});

test('the HTML downloaded from Captions includes the latest transcript edit (#918)', async ({ page }) => {
  const downloadHtml = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.evaluate(() => document.getElementById('download-html').click()),
    ]);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };

  // Build the link once so a missed rebuild downloads stale HTML.
  const edit = 'freshword918';
  expect(await downloadHtml()).not.toContain(edit);
  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(3).click();
  await page.keyboard.press('End');
  await page.keyboard.type(edit);
  await expect(page.locator('#hypertranscript')).toContainText(edit);

  await page.evaluate(() => document.getElementById('caption-editor-btn').click());
  await expect(page.locator('#captions-display .caption').first()).toBeVisible();
  await expect(page.locator('#hypertranscript')).toHaveCount(0);
  expect(await downloadHtml()).toContain(edit);
});

test('HTML→JSON→HTML round trip preserves every word, incl. zero-duration and no-data-d (#408)', async ({ page }) => {
  const r = await page.evaluate(() => {
    const html = `<article><section>
      <p><span data-m="1000" data-d="0" class="speaker">[A] </span>
         <span data-m="1000" data-d="500">one </span>
         <span data-m="1600">nodur </span>
         <span data-m="2000" data-d="0">zerolast </span></p>
      <p><span data-m="5000" data-d="0" class="speaker">[B] </span>
         <span data-m="5000" data-d="400">two </span></p>
    </section></article>`;
    const json = htmlToJSON(html);
    const back = jsonToHTML(json);
    return { jsonWords: json.words.map((w) => w.text), back };
  });
  expect(r.jsonWords).toEqual(['one', 'nodur', 'zerolast', 'two']);
  for (const w of ['one ', 'nodur ', 'zerolast ', 'two ']) {
    expect(r.back).toContain(`>${w}</span>`);
  }
});

test('strikethrough survives serialization; word text is escaped', async ({ page }) => {
  const html = await page.evaluate(() => {
    const t = document.querySelector('#hypertranscript');
    const spans = [...t.querySelectorAll('span[data-m]')].filter((s) => !s.classList.contains('speaker'));
    spans[1].style.textDecoration = 'line-through';
    spans[2].textContent = '<inaudible> ';
    return window.serializeTranscriptHtml(t);
  });
  expect(html).toMatch(/style="text-decoration: line-through;">/);
  expect(html).toMatch(/&lt;inaudible&gt; /);
  expect(html).not.toMatch(/<inaudible>/);
});

// Serialization must never cost a word its timing. The save path derives the
// project JSON from this output (hyperaudio-save.js gather()), so a span whose
// data-m is dropped here is not merely un-timed — it disappears from the JSON,
// and reopen rebuilds the transcript without it. Two shapes contenteditable
// produces that used to be flattened to plain text: a wrapper AROUND word spans
// (⌘B over a selection, or paste-injected markup, #487), and words parked
// outside any <p>.
test('word timings survive wrappers and stray placement (#486 review)', async ({ page }) => {
  const cases = await page.evaluate(() => {
    const build = (inner) => {
      const d = document.createElement('div');
      d.innerHTML = '<article><section>' + inner + '</section></article>';
      return d;
    };
    const roundTrip = (root) => {
      const before = htmlToJSON(root.innerHTML).words.map((w) => `${w.text}@${w.start}`);
      const after = htmlToJSON(window.serializeTranscriptHtml(root)).words.map((w) => `${w.text}@${w.start}`);
      return { before, after };
    };
    return {
      // <b> wrapping two of the four words
      wrapper: roundTrip(build('<p><span data-m="0" data-d="100">one </span>'
        + '<b><span data-m="100" data-d="100">two </span><span data-m="200" data-d="100">three </span></b>'
        + '<span data-m="300" data-d="100">four </span></p>')),
      // a word left as a direct child of <section>, alongside a real <p>
      orphan: roundTrip(build('<p><span data-m="0" data-d="100">alpha </span></p>'
        + '<span data-m="100" data-d="100">orphan </span>')),
      // no paragraph structure at all (the pre-existing fallback)
      noParagraphs: roundTrip(build('<span data-m="0" data-d="100">solo </span>'
        + '<span data-m="100" data-d="100">words </span>')),
    };
  });

  expect(cases.wrapper.after).toEqual(cases.wrapper.before);
  expect(cases.wrapper.after).toHaveLength(4);
  expect(cases.orphan.after).toEqual(cases.orphan.before);
  expect(cases.noParagraphs.after).toEqual(cases.noParagraphs.before);
});

// #492 — every transcript carries at least one paragraph. Three JSON→markup
// projections existed, and on paragraph-less input (words present,
// paragraphs: []) they gave three different answers: jsonToHTML fell back to a
// single <p>, buildTranscriptDomFromJson synthesised an unbounded range, and
// jsonToHtml — reachable from the JSON import path and exposed to native apps —
// emitted <article><section></section></article>, losing every word. They now
// share one normaliser, so the only acceptable answer is "all the words".
test('every projection keeps all the words when the JSON has no paragraphs (#492)', async ({ page }) => {
  const counts = await page.evaluate(() => {
    const transcript = {
      words: [
        { start: 0, end: 0.5, text: 'one' },
        { start: 0.5, end: 1, text: 'two' },
        { start: 1, end: 1.5, text: 'three' },
      ],
      paragraphs: [],
    };
    const spansIn = (html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return [...doc.querySelectorAll('span[data-m]:not(.speaker)')].map((s) => s.textContent.trim());
    };
    return {
      normalized: window.normalizeTranscriptParagraphs(transcript).paragraphs,
      // the transcript's own projection (html-json-converter.js)
      jsonToHTML: spansIn(window.jsonToHTML(transcript)),
      // the import / native-app projection (hyperaudio-lite-editor-export.js)
      jsonToHtml: spansIn(window.jsonToHtml(transcript)),
      // and the input is not mutated on the way through
      untouched: transcript.paragraphs.length,
    };
  });

  expect(counts.jsonToHTML).toEqual(['one', 'two', 'three']);
  expect(counts.jsonToHtml).toEqual(['one', 'two', 'three']);
  // one unattributed paragraph spanning the words (§ 3.6 allows speaker: null)
  expect(counts.normalized).toEqual([{ start: 0, end: 1.5, speaker: null }]);
  expect(counts.untouched).toBe(0);
});
