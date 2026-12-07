// #894 — The Captions view took up to a minute to open on a long transcript.
// a11y.js searched every caption row again for each row added, and every
// button in every row started daisyUI's pop animation. A long transcript now
// shows "Loading captions…" while its rows are built. A short one is built
// straight away, as before.
// #895 — A long list of rows is added to the page a batch at a time. Until
// the last is in, the rows can't be edited and nothing reads the captions
// from them.
import { test, expect, webkit } from '@playwright/test';

async function open(page) {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await expect.poll(() => page.evaluate(() => window.HyperaudioSave.library.currentId())).not.toBeNull();
}

// Writes a transcript of the given number of words into the page
async function longTranscript(page, count) {
  await page.evaluate((n) => {
    const words = ['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'a', 'lazy', 'dog', 'today.'];
    let html = '<article><section>';
    for (let i = 0; i < n; i += 50) {
      html += '<p>';
      for (let j = i; j < Math.min(i + 50, n); j++) {
        html += `<span data-m="${j * 300}" data-d="250">${words[j % words.length]} </span>`;
      }
      html += '</p>';
    }
    html += '</section></article>';
    document.getElementById('hypertranscript').innerHTML = html;
  }, count);
}

// Clicks the Captions button and reports what's on the page before anything
// else can run
function clickCaptions(page) {
  return page.evaluate(() => {
    document.getElementById('caption-editor-btn').click();
    return {
      loading: document.querySelector('.transcript-holder .captions-loading')?.textContent || null,
      rows: document.querySelectorAll('#captions-display .caption').length,
      pressed: document.getElementById('caption-editor-btn').getAttribute('aria-pressed'),
    };
  });
}

// Waits until every row is on the page
async function allRows(page) {
  await page.waitForSelector('#captions-display .caption');
  await expect.poll(() => page.evaluate(() => window.captionRowsArriving()), { timeout: 30000 }).toBe(false);
  return page.locator('#captions-display .caption').count();
}

// The rows' text, from the page
function rowText(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#captions-display .caption'))
    .map((r) => [r.querySelector('.start').value, r.querySelector('.end').value, r.querySelector('textarea.lines').value].join('|')));
}

test.beforeEach(async ({ page }) => { await open(page); });

test('a long transcript says it is loading, then shows its rows', async ({ page }) => {
  await longTranscript(page, 8000);
  const now = await clickCaptions(page);
  expect(now).toEqual({ loading: 'Loading captions…', rows: 0, pressed: 'true' });
  expect(await allRows(page)).toBeGreaterThan(300);
  await expect(page.locator('.captions-loading')).toHaveCount(0);
  await expect(page.locator('#captions-display')).not.toHaveAttribute('aria-busy', 'true');
  const regenerate = page.locator('#regenerate-float-btn');
  await expect(regenerate).toHaveAttribute('tabindex', '0');
  await expect(regenerate).toHaveAttribute('data-a11y-wired', '1');
  const animation = await page.locator('#captions-display .caption .btn').first().evaluate((b) => getComputedStyle(b).animationName);
  expect(animation).toBe('none');
});

test('going back before the rows are built keeps the transcript', async ({ page }) => {
  await longTranscript(page, 8000);
  const before = await page.locator('#hypertranscript [data-m]').count();
  await page.evaluate(() => {
    document.getElementById('caption-editor-btn').click();
    document.getElementById('transcript-editor-btn').click();
  });
  await page.waitForTimeout(500);
  await expect(page.locator('#captions-display')).toHaveCount(0);
  await expect(page.locator('.captions-loading')).toHaveCount(0);
  expect(await page.locator('#hypertranscript [data-m]').count()).toBe(before);
  await expect(page.locator('#transcript-editor-btn')).toHaveAttribute('aria-pressed', 'true');
  // and the view still opens afterwards
  await page.click('#caption-editor-btn');
  expect(await allRows(page)).toBeGreaterThan(300);
});

test('rows arrive in batches, and cannot be edited or read until they are all in', async ({ page }) => {
  await longTranscript(page, 8000);
  // checked in the page as soon as the first rows are in, before the next batch
  const during = await page.evaluate(() => new Promise((resolve) => {
    const holder = document.querySelector('.transcript-holder');
    const watch = new MutationObserver(() => {
      const rows = document.querySelectorAll('#captions-display .caption');
      if (rows.length === 0) return;
      watch.disconnect();
      const area = rows[0].querySelector('textarea.lines');
      const typing = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: 'x' });
      area.dispatchEvent(typing);
      const href = document.getElementById('download-vtt').getAttribute('href');
      generateCaptionsFromCaptionEditor();
      resolve({
        arriving: window.captionRowsArriving(),
        busy: document.getElementById('captions-display').getAttribute('aria-busy'),
        rows: rows.length,
        typingRefused: typing.defaultPrevented,
        linksUntouched: document.getElementById('download-vtt').getAttribute('href') === href,
        speakers: window.captionSpeakerList().length,
      });
    });
    watch.observe(holder, { childList: true, subtree: true });
    document.getElementById('caption-editor-btn').click();
  }));
  const total = await allRows(page);
  expect(during.arriving).toBe(true);
  expect(during.busy).toBe('true');
  expect(during.rows).toBeLessThan(total);
  expect(during.typingRefused).toBe(true);
  expect(during.linksUntouched).toBe(true);
  // the speaker list comes from the cache, which has every caption
  expect(during.speakers).toBe(total);
  // and once they're all in, the rows edit as before
  const typed = await page.evaluate(() => {
    const area = document.querySelector('#captions-display .caption textarea.lines');
    const typing = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: 'x' });
    area.dispatchEvent(typing);
    return typing.defaultPrevented;
  });
  expect(typed).toBe(false);
});

test('leaving while rows arrive keeps every caption for next time', async ({ page }) => {
  await longTranscript(page, 8000);
  await page.click('#caption-editor-btn');
  const full = (await allRows(page), await rowText(page));
  await page.click('#transcript-editor-btn');
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption');
  await page.click('#transcript-editor-btn');
  await expect(page.locator('#captions-display')).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(page.locator('#captions-display')).toHaveCount(0);
  await page.click('#caption-editor-btn');
  await allRows(page);
  expect(await rowText(page)).toEqual(full);
});

test('hand-edited captions on a long transcript come back in batches, edit included', async ({ page }) => {
  await longTranscript(page, 8000);
  await page.click('#caption-editor-btn');
  await allRows(page);
  const area = page.locator('#captions-display .caption textarea.lines').first();
  await area.fill('Zebra crossing');
  await area.blur();
  await expect.poll(() => page.evaluate(() => typeof captionCache === 'string' && captionCache.includes('Zebra crossing'))).toBe(true);
  const edited = await rowText(page);
  await page.click('#transcript-editor-btn');
  await page.evaluate(() => localStorage.setItem('noCaptionAlert', 'true'));
  const batched = await page.evaluate(() => new Promise((resolve) => {
    const watch = new MutationObserver(() => {
      if (document.querySelector('#captions-display .caption') === null) return;
      watch.disconnect();
      resolve(window.captionRowsArriving());
    });
    watch.observe(document.querySelector('.transcript-holder'), { childList: true, subtree: true });
    document.getElementById('caption-editor-btn').click();
  }));
  expect(batched).toBe(true);
  await allRows(page);
  expect(await rowText(page)).toEqual(edited);
});

test('a short transcript is built straight away', async ({ page }) => {
  const now = await clickCaptions(page);
  expect(now.loading).toBeNull();
  expect(now.rows).toBeGreaterThan(0);
  expect(now.pressed).toBe('true');
});

test('dialog labels added later are still made keyboard buttons', async ({ page }) => {
  const wired = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // a label added with its toggle already on the page
    const t1 = document.createElement('div');
    t1.innerHTML = '<input type="checkbox" id="zz-a11y-one" class="modal-toggle">';
    document.body.appendChild(t1);
    await tick();
    const l1 = document.createElement('label');
    l1.setAttribute('for', 'zz-a11y-one');
    document.body.appendChild(l1);
    // a label added before its toggle
    const l2 = document.createElement('label');
    l2.setAttribute('for', 'zz-a11y-two');
    document.body.appendChild(l2);
    await tick();
    const t2 = document.createElement('div');
    t2.innerHTML = '<input type="checkbox" id="zz-a11y-two" class="modal-toggle">';
    document.body.appendChild(t2);
    await tick();
    return [l1.getAttribute('tabindex'), l2.getAttribute('tabindex')];
  });
  expect(wired).toEqual(['0', '0']);
});

test('WebKit: a long transcript says it is loading, then shows its rows', async ({ baseURL }) => {
  const browser = await webkit.launch();
  try {
    const page = await (await browser.newContext({ baseURL })).newPage();
    await open(page);
    await longTranscript(page, 8000);
    const now = await clickCaptions(page);
    expect(now.loading).toBe('Loading captions…');
    expect(await allRows(page)).toBeGreaterThan(300);
    await expect(page.locator('.captions-loading')).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
