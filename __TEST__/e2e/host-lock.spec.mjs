// #910 (from #822) — a host app that embeds the editor can lock editing for its own
// reasons, such as an expired trial: HyperaudioSave.lockForHost({ message,
// actionLabel, onAction }) and unlockForHost(). The read-only indicator shows
// the host's message and action, nothing in the editor lifts the lock, Save
// and playback still work, and locking doesn't mark the project as modified.
// The other routes a read-only project is protected from are in
// read-only-gaps.spec.mjs (#911).
import { test, expect } from '@playwright/test';

async function load(page) {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.waitForFunction(async () => (await window.HyperaudioSave.library.list()).length >= 1);
}

const lock = (page) => page.evaluate(() => {
  window.__hostActions = 0;
  window.HyperaudioSave.lockForHost({
    message: 'Your trial has ended, so editing is locked.',
    actionLabel: 'Buy a licence',
    onAction: () => { window.__hostActions += 1; },
  });
});

const state = (page) => page.evaluate(() => ({
  editable: document.getElementById('hypertranscript').getAttribute('contenteditable'),
  readOnly: window.HyperaudioSave.isReadOnly(),
  reason: window.HyperaudioSave.readOnlyReason(),
  save: document.getElementById('project-save-btn').disabled,
  strike: document.getElementById('strikethrough').disabled,
  dirty: document.getElementById('project-save-btn').classList.contains('dirty'),
}));

test('the host locks and unlocks editing, without marking the project modified', async ({ page }) => {
  await load(page);
  const before = await state(page);
  expect(before).toMatchObject({ editable: 'true', readOnly: false, reason: null });
  await lock(page);
  expect(await state(page)).toEqual({
    editable: 'false', readOnly: true, reason: 'host',
    save: false,           // Save stays, so earlier changes aren't stranded
    strike: true,
    dirty: before.dirty,
  });
  await expect(page.locator('#project-readonly-badge')).toBeVisible();
  await page.evaluate(() => window.HyperaudioSave.unlockForHost());
  expect(await state(page)).toEqual({ ...before, reason: null, readOnly: false });
  await expect(page.locator('#project-readonly-badge')).toBeHidden();
});

test('the indicator shows the host’s message, and its action only when chosen', async ({ page }) => {
  await load(page);
  await lock(page);
  await page.click('#project-readonly-badge');
  const dialog = page.locator('#project-dialog.modal-open');
  await expect(dialog).toContainText('Your trial has ended');
  await expect(page.locator('#project-dialog-confirm')).toHaveText('Buy a licence');
  await page.click('#project-dialog-cancel');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.__hostActions)).toBe(0);
  await page.click('#project-readonly-badge');
  await page.click('#project-dialog-confirm');
  expect(await page.evaluate(() => window.__hostActions)).toBe(1);
  // still locked: the action is the host's to act on
  expect((await state(page)).readOnly).toBe(true);
});

test('without an action, the indicator just explains', async ({ page }) => {
  await load(page);
  await page.evaluate(() => window.HyperaudioSave.lockForHost({ message: 'Locked by the app.' }));
  await page.click('#project-readonly-badge');
  await expect(page.locator('#project-dialog.modal-open')).toContainText('Locked by the app.');
  await expect(page.locator('#project-dialog-confirm')).toHaveText('OK');
  await expect(page.locator('#project-dialog-cancel')).toBeHidden();
  await page.click('#project-dialog-confirm');
});

test('the lock stays when another project is opened', async ({ page }) => {
  await load(page);
  const first = await page.evaluate(() => window.HyperaudioSave.library.currentId());
  const copy = await page.evaluate((id) => window.HyperaudioSave.library.duplicate(id), first);
  expect(copy).toBeTruthy();
  await lock(page);
  // opening a project releases and takes the project lock, which clears the
  // other-tab reason, and must leave the host's
  const other = await page.evaluate(async (id) => {
    const list = await window.HyperaudioSave.library.list();
    const target = list.find((p) => p.id !== id);
    await window.HyperaudioSave.library.open(target.id);
    return window.HyperaudioSave.library.currentId();
  }, first);
  expect(other).not.toBe(first);
  await page.waitForSelector('#hypertranscript [data-m]');
  expect(await state(page)).toMatchObject({ editable: 'false', readOnly: true, reason: 'host' });
  await expect(page.locator('#project-readonly-badge')).toBeVisible();
});

test('a lock set before the page is built shows once it is', async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      window.HyperaudioSave.lockForHost({ message: 'Locked from the start.' });
    });
  });
  await load(page);
  await expect(page.locator('#project-readonly-badge')).toBeVisible();
  expect(await state(page)).toMatchObject({ editable: 'false', readOnly: true, reason: 'host', save: false });
});

test('locked, undo and redo leave the transcript alone', async ({ page }) => {
  await load(page);
  const word = page.locator('#hypertranscript span[data-m]:not(.speaker)').first();
  await word.click();
  await page.keyboard.press('End');
  await page.keyboard.type('zz');
  await expect(word).toContainText('zz');
  await page.waitForTimeout(1200);   // past the history's coalescing
  // the words, not the markup: a click moves the playhead, which restyles them
  const text = () => page.locator('#hypertranscript').textContent();
  const before = await text();
  await lock(page);
  await page.locator('#hypertranscript span[data-m]:not(.speaker)').nth(2).click();
  const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'));
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+Shift+z`);
  await page.keyboard.press(`${mod}+z`);
  await page.waitForTimeout(300);
  expect(await text()).toBe(before);
  expect(before).toContain('zz');
});

test('locked, a caption edit isn\u2019t undone', async ({ page }) => {
  await load(page);
  await page.click('#caption-editor-btn');
  await page.waitForSelector('#captions-display .caption textarea.lines');
  const box = page.locator('#captions-display .caption:nth-child(2) textarea.lines');
  await box.click();
  await page.keyboard.type('Q');
  const typed = await box.inputValue();
  await lock(page);
  await page.locator('#playbar-seek').focus();
  const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'));
  await page.keyboard.press(`${mod}+z`);
  expect(await box.inputValue()).toBe(typed);
});

test('locked, Save still saves changes made before the lock', async ({ page }) => {
  await load(page);
  const word = page.locator('#hypertranscript span[data-m]:not(.speaker)').first();
  await word.click();
  await page.keyboard.press('End');
  await page.keyboard.type('qq');
  await expect(page.locator('#project-save-btn')).toHaveClass(/dirty/);
  await lock(page);
  const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'));
  await page.keyboard.press(`${mod}+s`);
  await expect(page.locator('#project-save-btn')).not.toHaveClass(/dirty/);
  await expect(page.locator('#project-dialog.modal-open')).toHaveCount(0);
});

test('locked, the project can’t be transcribed again', async ({ page }) => {
  await load(page);
  await lock(page);
  const id = await page.evaluate(() => window.HyperaudioSave.library.currentId());
  const reason = await page.evaluate((pid) => window.hyperaudioTranscribeFromProject(pid), id);
  expect(reason).toContain('Editing is locked');
  expect(await page.isChecked('#transcribe-modal')).toBe(false);
});
