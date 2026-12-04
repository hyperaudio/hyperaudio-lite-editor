// #882 — after a visit to the Captions view, the transcript lost its guards
// against formatting, and Find stopped following edits. Going back puts a
// copy of the transcript on the page, and a copy has none of the listeners
// that were attached to the original. They now listen on the document.
import { test, expect, webkit, chromium } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.click('#caption-editor-btn');
  await page.click('#transcript-editor-btn');
  await page.waitForSelector('#hypertranscript [data-m]');
});

const caretIn = (page, index, offset) => page.evaluate(({ index, offset }) => {
  const ht = document.getElementById('hypertranscript');
  ht.focus();
  const span = [...ht.querySelectorAll('span[data-m]:not(.speaker)')][index];
  const range = document.createRange();
  range.setStart(span.firstChild, offset);
  range.collapse(true);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
}, { index, offset });

// a browser may aim the paste at the transcript, a word, or the word's text
for (const at of ['transcript', 'text node']) {
  test(`a formatted paste aimed at the ${at} arrives as plain text (#882, #487)`, async ({ page }) => {
    await caretIn(page, 1, 0);
    await page.evaluate((aim) => {
      const ht = document.getElementById('hypertranscript');
      const target = aim === 'transcript' ? ht : ht.querySelectorAll('span[data-m]:not(.speaker)')[1].firstChild;
      const dt = new DataTransfer();
      dt.setData('text/html', '<b>bold</b> <i>words</i> ');
      dt.setData('text/plain', 'bold words ');
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, at);
    await expect(page.locator('#hypertranscript')).toContainText('bold words');
    expect(await page.evaluate(() => document.querySelectorAll('#hypertranscript b, #hypertranscript i').length)).toBe(0);
  });
}

test('⌘B, ⌘I and ⌘U are held back, and formatting from a menu too (#882)', async ({ page }) => {
  await caretIn(page, 1, 0);
  const res = await page.evaluate(() => {
    const ht = document.getElementById('hypertranscript');
    const target = ht.querySelector('span[data-m]:not(.speaker)');
    const keys = ['b', 'i', 'u'].map((key) => {
      const e = new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    });
    const fmt = new InputEvent('beforeinput', { inputType: 'formatBold', bubbles: true, cancelable: true });
    target.dispatchEvent(fmt);
    return { keys, format: fmt.defaultPrevented };
  });
  expect(res).toEqual({ keys: [true, true, true], format: true });
});

test('Find follows what is typed into the transcript (#882)', async ({ page }) => {
  await page.evaluate(() => {
    const sb = document.querySelector('#search-box');
    sb.value = 'widget';
    sb.dispatchEvent(new KeyboardEvent('keyup'));
  });
  await page.click('#find-replace-toggle');
  await expect(page.locator('#replace-panel')).toBeVisible();
  const before = await page.locator('#hypertranscript mark.search-mark').count();
  await caretIn(page, 4, 0);
  await page.keyboard.type('widget ');
  await page.waitForTimeout(1600); // the debounced re-search
  expect(await page.locator('#hypertranscript mark.search-mark').count()).toBe(before + 1);
});

// In Safari's engine too, with real typing; and the Captions view holds no
// transcript, so its caption boxes are outside these listeners
test('WebKit: after the Captions view, Find follows typing and the Captions view has no transcript (#882)', async ({ baseURL }) => {
  let browser;
  try {
    browser = await webkit.launch();
  } catch (e) {
    test.skip(true, `WebKit build not installed: ${e.message}`);
    return;
  }
  try {
    const page = await (await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto('/index.html');
    await page.waitForSelector('#hypertranscript [data-m]');
    await page.click('#caption-editor-btn');
    expect(await page.evaluate(() => document.querySelector('#hypertranscript'))).toBeNull();
    await page.click('#transcript-editor-btn');
    await page.waitForSelector('#hypertranscript [data-m]');
    await page.evaluate(() => {
      const sb = document.querySelector('#search-box');
      sb.value = 'widget';
      sb.dispatchEvent(new KeyboardEvent('keyup'));
    });
    await page.click('#find-replace-toggle');
    const before = await page.locator('#hypertranscript mark.search-mark').count();
    await caretIn(page, 4, 0);
    await page.keyboard.type('widget ');
    await page.waitForTimeout(1600);
    expect(await page.locator('#hypertranscript mark.search-mark').count()).toBe(before + 1);
  } finally {
    await browser.close();
  }
});
