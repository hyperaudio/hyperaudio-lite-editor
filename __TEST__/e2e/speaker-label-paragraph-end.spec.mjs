// #418 — a bracketed label typed at the end of a paragraph's last word was
// taken out of the word and then lost: the label is timed to the next word,
// and the code looked for it only in the same paragraph. It now looks in the
// next paragraph, or at the end of the transcript takes the end of the word
// it was typed after.
import { test, expect, webkit, chromium } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
});

// the caret just after the last word of paragraph `which` ('first' or 'last')
const caretAtParagraphEnd = (page, which) => page.evaluate((w) => {
  const ps = [...document.querySelectorAll('#hypertranscript p')].filter((p) => p.querySelector('[data-m]:not(.speaker)'));
  const p = w === 'first' ? ps[0] : ps[ps.length - 1];
  const words = p.querySelectorAll('[data-m]:not(.speaker)');
  const last = words[words.length - 1];
  const text = last.firstChild;
  const range = document.createRange();
  range.setStart(text, text.textContent.trimEnd().length);
  range.collapse(true);
  document.getElementById('hypertranscript').focus();
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  return { m: last.getAttribute('data-m'), d: last.getAttribute('data-d'),
    nextM: (() => { const all = [...document.querySelectorAll('#hypertranscript span[data-m]')]; const n = all[all.indexOf(last) + 1]; return n ? n.getAttribute('data-m') : null; })() };
}, which);

const labelSpan = (page) => page.evaluate(() => {
  const s = [...document.querySelectorAll('#hypertranscript span')].find((e) => e.textContent.includes('[laughs]'));
  return s ? { text: s.textContent.trim(), m: s.getAttribute('data-m'), speaker: s.classList.contains('speaker') } : null;
});

for (const which of ['first', 'last']) {
  test(`a label typed at the end of the ${which} paragraph stays, as its own span (#418)`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const at = await caretAtParagraphEnd(page, which);
    await page.keyboard.type(' [laughs]');
    // the tidy-up gives the label its own span
    await expect.poll(async () => (await labelSpan(page) || {}).speaker, { timeout: 5000 }).toBe(true);
    expect(errors).toEqual([]);
    const label = await labelSpan(page);
    expect(label.text).toBe('[laughs]');
    // timed to the next word, or at the end of the transcript to the word's own end
    expect(label.m).toBe(at.nextM !== null ? at.nextM : String(Number(at.m) + Number(at.d)));
  });
}

// A word typed straight after a label mid-paragraph stays its own word, and
// doesn't run into the word after it (the caret change for #418 did that)
for (const [engineName, engine] of [['WebKit', webkit], ['Chromium', chromium]]) {
  test(`${engineName}: a word typed after a mid-paragraph label stays its own word (#418)`, async ({ baseURL }) => {
    let browser;
    try {
      browser = await engine.launch();
    } catch (e) {
      test.skip(true, `${engineName} build not installed: ${e.message}`);
      return;
    }
    try {
      const page = await (await browser.newContext({ baseURL, serviceWorkers: 'block' })).newPage();
      await page.goto('/index.html');
      await page.waitForSelector('#hypertranscript [data-m]');
      const after = await page.evaluate(() => {
        const words = document.querySelector('#hypertranscript p').querySelectorAll('[data-m]:not(.speaker)');
        const word = words[3];
        const range = document.createRange();
        range.setStart(word.firstChild, word.firstChild.textContent.trimEnd().length);
        range.collapse(true);
        document.getElementById('hypertranscript').focus();
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
        return words[4].textContent.trim();
      });
      await page.keyboard.type(' [laughs]');
      await expect.poll(async () => (await labelSpan(page) || {}).speaker, { timeout: 5000 }).toBe(true);
      await page.keyboard.type('hello');
      // past the tidy-up, which is when the words used to run together
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => [...document.querySelectorAll('#hypertranscript span')]
        .map((s) => s.textContent.trim()).filter((t) => t.includes('hello')))).toEqual(['hello']);
      expect(await page.evaluate((w) => [...document.querySelectorAll('#hypertranscript span')]
        .some((s) => s.textContent.trim() === w), after)).toBe(true);
    } finally {
      await browser.close();
    }
  });
}
