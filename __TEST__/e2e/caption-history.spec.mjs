// #535 — undo and redo in the Captions view. The transcript's history stands
// down there, so a caption edit could only be undone by the browser's undo
// inside the box being typed in, which knew nothing of insert, merge or
// delete, or of a time set from the playhead.
import { test, expect } from '@playwright/test';

const ROW = '#captions-display .caption';
const row = (page, n) => page.locator(`${ROW}:nth-child(${n})`);

async function openCaptions(page) {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.click('#caption-editor-btn');
  await page.waitForSelector(ROW);
  const notice = page.locator('#project-dialog.modal-open');
  if (await notice.isVisible()) await page.click('#project-dialog-confirm');
}

const state = (page) => page.evaluate(() => [...document.querySelectorAll('#captions-display .caption')]
  .map((r) => [r.querySelector('.start').value, r.querySelector('.end').value, r.querySelector('textarea.lines').value]));
const track = (page) => page.evaluate(() => decodeURIComponent(document.getElementById('hyperplayer-vtt').src.split(',')[1] || ''));

test('typing in a caption is undone and redone as one step', async ({ page }) => {
  await openCaptions(page);
  const before = await state(page);
  const box = row(page, 2).locator('textarea.lines');
  await box.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' extra');
  await expect(box).toHaveValue(/ extra/);
  const typed = await state(page);
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
  expect(await track(page)).not.toContain('extra');
  await page.keyboard.press('Meta+Shift+z');
  expect(await state(page)).toEqual(typed);
  expect(await track(page)).toContain('extra');
});

test('a time set from the playhead is undone with the cursor on the player', async ({ page }) => {
  await openCaptions(page);
  const before = await state(page);
  await row(page, 2).locator('textarea.lines').click();
  await page.evaluate(() => {
    const v = document.getElementById('hyperplayer');
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => 75.5, set: () => {} });
  });
  await page.locator('#playbar-seek').focus();
  await page.keyboard.press('Control+BracketRight');
  await expect(row(page, 2).locator('.end')).toHaveValue('00:01:15.500');
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
});

test('insert, merge and delete are each undone', async ({ page }) => {
  await openCaptions(page);
  const before = await state(page);
  const menu = async (n, act) => {
    await row(page, n).locator('details.caption-menu summary').click();
    await row(page, n).locator(`[data-caption-action="${act}"]`).click();
  };
  await menu(2, 'insert');
  expect((await state(page)).length).toBe(before.length + 1);
  await page.locator('#playbar-seek').focus();
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
  await menu(2, 'merge');
  expect((await state(page)).length).toBe(before.length - 1);
  await page.locator('#playbar-seek').focus();
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
  await menu(3, 'delete');
  expect((await state(page)).length).toBe(before.length - 1);
  await page.locator('#playbar-seek').focus();
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
  // and the undone delete can be redone
  await page.keyboard.press('Meta+Shift+z');
  expect((await state(page)).length).toBe(before.length - 1);
});

test('undo in the search box is the search box’s own', async ({ page }) => {
  // WebKit keeps one undo list for the whole page and sends the caption an
  // undo too: the captions must stay as they are all the same
  await openCaptions(page);
  const box = row(page, 2).locator('textarea.lines');
  await box.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' kept');
  const typed = await state(page);
  await page.locator('#search-box').click();
  await page.keyboard.type('abc');
  // the platform's own undo key, so the box's native undo runs on Linux too
  await page.keyboard.press('ControlOrMeta+z');
  expect(await state(page)).toEqual(typed);
  // and the search box's own undo still works
  expect(await page.inputValue('#search-box')).not.toBe('abc');
});

test('the history starts afresh when the Captions view is opened again', async ({ page }) => {
  await openCaptions(page);
  const box = row(page, 2).locator('textarea.lines');
  await box.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' later');
  expect(await page.evaluate(() => window.captionHistory.canUndo())).toBe(true);
  await page.click('#transcript-editor-btn');
  await page.click('#caption-editor-btn');
  await page.waitForSelector(ROW);
  expect(await page.evaluate(() => window.captionHistory.canUndo())).toBe(false);
});

test('two changes are two steps: one undo takes back only the last', async ({ page }) => {
  await openCaptions(page);
  const box = row(page, 2).locator('textarea.lines');
  await box.click();
  await page.keyboard.type('X');
  const typed = await state(page);
  await page.evaluate(() => {
    const v = document.getElementById('hyperplayer');
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => 75.5, set: () => {} });
  });
  await page.keyboard.press('Control+BracketRight');
  const timed = await state(page);
  expect(timed).not.toEqual(typed);
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(typed);
  await page.keyboard.press('Meta+Shift+z');
  expect(await state(page)).toEqual(timed);
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the undo and redo buttons undo caption edits', async ({ page }, testInfo) => {
    await openCaptions(page);
    const undo = page.locator('#transcript-undo');
    const redo = page.locator('#transcript-redo');
    await expect(undo).toBeHidden();   // nothing to undo yet
    const before = await state(page);
    await row(page, 2).locator('details.caption-menu summary').click();
    await row(page, 2).locator('[data-caption-action="delete"]').click();
    await expect(undo).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('caption-undo-touch.png') });
    await undo.tap();
    expect(await state(page)).toEqual(before);
    await expect(redo).toBeVisible();
    await redo.tap();
    expect((await state(page)).length).toBe(before.length - 1);
  });
});

test('an undone edit stays undone after a trip to the transcript and back', async ({ page }) => {
  await openCaptions(page);
  const before = await state(page);
  const box = row(page, 2).locator('textarea.lines');
  await box.click();
  await page.keyboard.type('Z');
  await page.keyboard.press('Tab');     // leaving the box commits the change
  await page.locator('#playbar-seek').focus();
  await page.keyboard.press('Meta+z');
  expect(await state(page)).toEqual(before);
  await page.click('#transcript-editor-btn');
  await page.click('#caption-editor-btn');
  await page.waitForSelector(ROW);
  expect(await state(page)).toEqual(before);
  expect(await track(page)).not.toContain('Z');
});
