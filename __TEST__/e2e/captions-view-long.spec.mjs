// #894 — The Captions view took up to a minute to open on a long transcript.
// a11y.js searched every caption row again for each row added, and every
// button in every row started daisyUI's pop animation. A long transcript now
// shows "Loading captions…" while its rows are built. A short one is built
// straight away, as before.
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

test.beforeEach(async ({ page }) => { await open(page); });

test('a long transcript says it is loading, then shows its rows', async ({ page }) => {
  await longTranscript(page, 8000);
  const now = await clickCaptions(page);
  expect(now).toEqual({ loading: 'Loading captions…', rows: 0, pressed: 'true' });
  await page.waitForSelector('#captions-display .caption');
  await expect(page.locator('.captions-loading')).toHaveCount(0);
  expect(await page.locator('#captions-display .caption').count()).toBeGreaterThan(100);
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
  await page.waitForSelector('#captions-display .caption');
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
    await page.waitForSelector('#captions-display .caption');
    await expect(page.locator('.captions-loading')).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
