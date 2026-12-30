/**
 * playback-keys.js
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 *
 * Keys to skip back, play or pause, and skip forward while editing (#909),
 * so going over a passage doesn't mean reaching for the mouse each time.
 *
 * Ctrl+J, Ctrl+K and Ctrl+L on a Mac, Alt+J, Alt+K and Alt+L elsewhere: the
 * J, K and L that video editors use, with the modifier the Captions view's
 * Ctrl+[ and Ctrl+] already use, for the same reason. The arrows are taken:
 * with Option or Ctrl they move the cursor a word at a time, and on a Mac
 * Ctrl with an arrow switches desktops. Option and AltGr type characters, so
 * a Mac uses Ctrl and elsewhere Alt counts only without Ctrl or AltGr. The
 * keys are matched by position (event.code), whatever they print.
 *
 * They work anywhere in the editor, the transcript and the captions
 * included, but not while a dialog is open. The jump is a setting, Settings
 * ▸ Playback ▸ Skip back and forward by, 5 seconds unless changed
 * (HyperaudioSettings, skipSeconds). Play and pause go through togglePlay,
 * as the play button does.
 *
 * Remove this file and its <script> tag, and nothing else changes.
 */
(function () {
  'use strict';

  const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
  const DEFAULT_SKIP = 5;

  const modifier = (event) => {
    if (event.metaKey || event.shiftKey) return false;
    if (IS_MAC) return event.ctrlKey && !event.altKey;
    const altGr = typeof event.getModifierState === 'function' && event.getModifierState('AltGraph');
    return event.altKey && !event.ctrlKey && !altGr;
  };

  // the setting, kept to a sensible range
  function skipSeconds() {
    const s = window.HyperaudioSettings;
    const raw = s && typeof s.get === 'function' ? Number(s.get('skipSeconds')) : NaN;
    return Number.isFinite(raw) && raw > 0 ? Math.min(60, Math.max(1, raw)) : DEFAULT_SKIP;
  }

  function skip(direction) {
    const p = document.getElementById('hyperplayer');
    if (p === null) return;
    const end = Number.isFinite(p.duration) ? p.duration : Infinity;
    p.currentTime = Math.min(end, Math.max(0, p.currentTime + direction * skipSeconds()));
  }

  function playOrPause() {
    if (typeof window.togglePlay === 'function') { window.togglePlay(); return; }
    const p = document.getElementById('hyperplayer');
    if (p !== null) { if (p.paused) p.play().catch(() => {}); else p.pause(); }
  }

  const ACTIONS = { KeyJ: () => skip(-1), KeyK: playOrPause, KeyL: () => skip(1) };

  document.addEventListener('keydown', (event) => {
    const act = ACTIONS[event.code];
    // held down, J and L keep skipping, but K doesn't flicker play and pause
    if (act === undefined || !modifier(event) || event.isComposing || (event.repeat && event.code === 'KeyK')) return;
    if (document.querySelector('.modal-toggle:checked, .modal.modal-open') !== null) return;
    event.preventDefault();
    act();
  }, true);

  window.HyperaudioPlaybackKeys = Object.freeze({ skipSeconds });
}());
