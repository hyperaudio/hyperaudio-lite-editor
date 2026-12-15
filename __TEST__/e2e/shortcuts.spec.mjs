// #853 — a list of the editor's keyboard shortcuts: ? opens it when the
// cursor isn't in the transcript or a text field, Escape closes it, and
// Settings ▸ Application ▸ Keyboard shortcuts opens it with a mouse. The keys
// shown match the platform, and the Captions view's In and Out keys are
// listed, since they were shown nowhere before.
import { test, expect } from '@playwright/test';

const isOpen = (page) => page.isChecked('#shortcuts-modal');

async function load(page, platform) {
  if (platform) {
    await page.addInitScript((p) => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => p, configurable: true });
    }, platform);
  }
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
}

test('? opens the list with focus on its ✕, and Escape closes it', async ({ page }) => {
  await load(page);
  await page.keyboard.press('Shift+Slash');
  expect(await isOpen(page)).toBe(true);
  await expect(page.locator('#shortcuts-list')).toBeVisible();
  // focus is in the dialog, on its ✕
  expect(await page.evaluate(() => document.activeElement.getAttribute('for'))).toBe('shortcuts-modal');
  await page.keyboard.press('Escape');
  expect(await isOpen(page)).toBe(false);
});

test('? is typed, not a shortcut, in the transcript and in text fields', async ({ page }) => {
  await load(page);
  await page.locator('#hypertranscript [data-m]').first().click();
  await page.keyboard.press('Shift+Slash');
  expect(await isOpen(page)).toBe(false);
  await page.locator('#search-box').click();
  await page.keyboard.press('Shift+Slash');
  expect(await isOpen(page)).toBe(false);
  expect(await page.inputValue('#search-box')).toBe('?');
});

test('? opens the list from the seek bar and a toggle, which type nothing', async ({ page }) => {
  await load(page);
  for (const control of ['#playbar-seek', '#show-speakers']) {
    await page.locator(control).focus();
    await page.keyboard.press('Shift+Slash');
    expect(await isOpen(page), control).toBe(true);
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(false);
  }
});

test('? does nothing while another dialog is open', async ({ page }) => {
  await load(page);
  await page.evaluate(() => { document.getElementById('info-modal').checked = true; });
  await page.keyboard.press('Shift+Slash');
  expect(await isOpen(page)).toBe(false);
});

test('Settings ▸ Application opens the list in place of Settings', async ({ page }) => {
  await load(page);
  await page.evaluate(() => {
    const m = document.getElementById('settings-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await page.click('#settings-shortcuts');
  expect(await page.isChecked('#settings-modal')).toBe(false);
  expect(await isOpen(page)).toBe(true);
});

test('a Mac is shown ⌘ and Ctrl+[ for the Captions view', async ({ page }) => {
  await load(page, 'MacIntel');
  const text = await page.locator('#shortcuts-list').textContent();
  expect(text).toContain('⌘S');
  expect(text).toContain('⌘⇧X');
  expect(text).toContain('Ctrl[');
  expect(text).toContain('Ctrl]');
  expect(text).not.toContain('Alt[');
});

test('Windows and Linux are shown Ctrl and Alt+[ for the Captions view', async ({ page }) => {
  await load(page, 'Win32');
  const text = await page.locator('#shortcuts-list').textContent();
  expect(text).toContain('Ctrl+S');
  expect(text).toContain('Ctrl+Shift+X');
  expect(text).toContain('Ctrl+Y');
  expect(text).toContain('Alt+[');
  expect(text).toContain('Alt+]');
  expect(text).not.toContain('⌘');
});
