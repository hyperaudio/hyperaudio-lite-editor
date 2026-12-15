// #911 — a project that is read-only because another tab is editing it
// (#653) could still be changed three ways: the Captions view's playhead keys
// set a caption's time, Transcribe again replaced the transcript, and the
// media export offered to regenerate the captions. Each is refused now.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// two tabs on the same project: the first owns it, the second is read-only
async function twoTabs(page, context) {
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  await page.waitForFunction(async () => (await window.HyperaudioSave.library.list()).length >= 1);
  const page2 = await context.newPage();
  await page2.goto('/index.html');
  await page2.waitForSelector('#hypertranscript [data-m]');
  await expect(page2.locator('#project-readonly-badge')).toBeVisible();
  return page2;
}

test('read-only, the caption keys leave a caption’s times alone', async ({ page, context }) => {
  const ro = await twoTabs(page, context);
  await ro.click('#caption-editor-btn');
  await ro.waitForSelector('#captions-display .caption .start');
  const first = () => ro.evaluate(() => {
    const row = document.querySelector('#captions-display .caption');
    return [row.querySelector('.start').value, row.querySelector('.end').value];
  });
  const times = await first();
  // the playhead inside the first caption, so the keys reach it by the playhead
  await ro.evaluate(() => {
    const row = document.querySelector('#captions-display .caption');
    const [h, m, s] = row.querySelector('.start').value.split(':').map(Number);
    const p = document.getElementById('hyperplayer');
    p.currentTime = h * 3600 + m * 60 + s + 0.2;
    p.dispatchEvent(new Event('seeked'));
  });
  await expect(ro.locator('#captions-display .caption').first()).toHaveClass(/caption-current/);
  await ro.evaluate(() => document.activeElement && document.activeElement.blur());
  const mod = await ro.evaluate(() => (/Mac/.test(navigator.platform) ? 'Control' : 'Alt'));
  await ro.keyboard.press(`${mod}+BracketLeft`);
  await ro.keyboard.press(`${mod}+BracketRight`);
  expect(await first()).toEqual(times);
  await ro.close();
});

test('read-only, the project can’t be transcribed again', async ({ page, context }) => {
  const ro = await twoTabs(page, context);
  const id = await ro.evaluate(() => window.HyperaudioSave.library.currentId());
  const reason = await ro.evaluate((pid) => window.hyperaudioTranscribeFromProject(pid), id);
  expect(reason).toContain('another tab');
  expect(await ro.isChecked('#transcribe-modal')).toBe(false);
  await ro.close();
});

test('read-only, the media export doesn’t offer to regenerate the captions', async ({ page, context }, testInfo) => {
  // the owning tab: imported captions and a struck word, saved for the other tab
  await page.goto('/index.html');
  await page.waitForSelector('#hypertranscript [data-m]');
  const vtt = testInfo.outputPath('talk.vtt');
  fs.writeFileSync(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nHello there\n\n00:00:00.500 --> 00:00:01.000\nfrom the video\n');
  const video = testInfo.outputPath('talk.mp4');
  fs.copyFileSync('__TEST__/fixtures/video-640x360.mp4', video);
  await page.evaluate(() => { document.getElementById('file-import-vtt-dialog').checked = true; });
  await page.setInputFiles('#vtt-file', video);
  await page.setInputFiles('#vtt', vtt);
  await page.click('#file-import-vtt');
  await expect(page.locator('#hypertranscript')).toContainText('Hello there');
  await page.evaluate(() => {
    const w = document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)')[1];
    w.style.textDecoration = 'line-through';
    w.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.evaluate(() => window.HyperaudioSave.autosaveNow());

  // the second tab opens that project read-only
  const ro = await context.newPage();
  await ro.goto('/index.html');
  await ro.waitForSelector('#hypertranscript [data-m]');
  await expect(ro.locator('#project-readonly-badge')).toBeVisible();
  await expect(ro.locator('#hypertranscript')).toContainText('Hello there');
  await ro.waitForFunction(() => document.getElementById('hyperplayer').readyState >= 1);
  await ro.evaluate(() => {
    const m = document.getElementById('export-modal');
    m.checked = true;
    m.dispatchEvent(new Event('change'));
  });
  await ro.waitForFunction(() => document.getElementById('export-format').options.length > 0, null, { timeout: 60000 });
  await ro.selectOption('#export-format', 'wav');
  await ro.evaluate(() => {
    const src = document.getElementById('export-source-edited');
    src.checked = true;
    src.dispatchEvent(new Event('change', { bubbles: true }));
    for (const [id, on] of [['export-zip', false], ['export-retime', false], ['export-project', false], ['export-vtt', true]]) {
      const box = document.getElementById(id);
      if (box && box.checked !== on) { box.checked = on; box.dispatchEvent(new Event('change', { bubbles: true })); }
    }
  });
  await ro.click('#export-start');
  const dialog = ro.locator('#project-dialog.modal-open');
  await expect(dialog).toContainText('Struck words may still be in the captions');
  await expect(ro.locator('#project-dialog-extra')).toBeHidden();
  await expect(dialog).not.toContainText('Regenerating');
  await expect(ro.locator('#project-dialog-confirm')).toHaveText('Export as they are');
  await ro.click('#project-dialog-cancel');
  await ro.close();
});
