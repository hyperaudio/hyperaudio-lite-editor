// #418 — a bracketed label typed at the end of a paragraph's last word was
// taken out of the word and then lost: the label is timed to the next word,
// and the code looked for it only in the same paragraph. It now looks in the
// next paragraph, or at the end of the transcript takes the end of the word
// it was typed after.
import { test, expect } from '@playwright/test';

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
