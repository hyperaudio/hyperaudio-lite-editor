/**
 * shortcuts.js
 * (C) The Hyperaudio Project
 * @version 1.3.65 — last changed in release 1.3.65
 * @license AGPL-3.0-only
 *
 * A list of the editor's keyboard shortcuts (#853). Strike out's shortcut was
 * only in a tooltip, and the Captions view's were nowhere at all, so someone
 * asking how to set a caption's time from the keyboard had no way to find out.
 *
 * Pressing ? opens the list, unless the cursor is in the transcript or
 * another text field, where ? is typed as usual. Settings ▸ Application ▸
 * Keyboard shortcuts opens it with a mouse. Escape or the ✕ closes it.
 *
 * The list is written here, not in the page, so the keys match the platform:
 * ⌘ on a Mac, Ctrl elsewhere. The modules that own the shortcuts are
 * editor-audio-cut.js (strike out), transcript-history.js and
 * caption-history.js (undo and redo),
 * hyperaudio-save.js (save), find-replace.js (search and replace),
 * playback-keys.js (skip and play) and caption-rows.js (the Captions view). A shortcut added there belongs here too.
 *
 * Remove this file, its <script> tag, the #shortcuts-modal markup and the
 * Keyboard shortcuts row in Settings, and nothing else changes.
 */
(function () {
  'use strict';

  const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
  const mac = (onMac, elsewhere) => (IS_MAC ? onMac : elsewhere);

  // Each row's keys are alternatives, each a list of keys pressed together,
  // shown with "or" between them unless the row gives another separator.
  const GROUPS = [
    {
      title: 'Anywhere',
      rows: [
        { keys: [mac(['⌘', 'S'], ['Ctrl', 'S'])], text: 'Save the project' },
        { keys: [['?']], text: 'Show this list' },
      ],
    },
    {
      title: 'Playing',
      rows: [
        { keys: [mac(['Ctrl', 'J'], ['Alt', 'J'])], text: () => `Skip back ${skipBy()}` },
        { keys: [mac(['Ctrl', 'K'], ['Alt', 'K'])], text: 'Play or pause' },
        { keys: [mac(['Ctrl', 'L'], ['Alt', 'L'])], text: () => `Skip forward ${skipBy()}` },
      ],
      note: 'They work while you type. How far they skip is in Settings ▸ Playback.',
    },
    {
      title: 'In the transcript',
      rows: [
        { keys: [mac(['⌘', 'Z'], ['Ctrl', 'Z'])], text: 'Undo, here and in the Captions view' },
        {
          keys: IS_MAC ? [['⌘', '⇧', 'Z']] : [['Ctrl', 'Shift', 'Z'], ['Ctrl', 'Y']],
          text: 'Redo, here and in the Captions view',
        },
        { keys: [mac(['⌘', '⇧', 'X'], ['Ctrl', 'Shift', 'X'])], text: 'Strike out the selected words, or put them back' },
      ],
    },
    {
      title: 'Search and replace',
      rows: [
        { keys: [['Esc']], text: 'In the search box, clear the search' },
        { keys: [['Enter']], text: 'In the Replace box, replace the current match' },
        { keys: [mac(['⇧', 'Enter'], ['Shift', 'Enter'])], text: 'In the Replace box, skip to the next match' },
      ],
    },
    {
      title: 'In the Captions view',
      rows: [
        { keys: [mac(['Ctrl', '['], ['Alt', '['])], text: 'Set a caption’s start to the playhead' },
        { keys: [mac(['Ctrl', ']'], ['Alt', ']'])], text: 'Set a caption’s end to the playhead' },
        {
          keys: [mac(['⌥', '↑'], ['Alt', '↑']), mac(['⌥', '↓'], ['Alt', '↓'])],
          sep: '/',
          text: 'In a start or end time, move it a tenth of a second later or earlier',
        },
        { keys: [['Esc']], text: 'Go back to setting times on the caption at the playhead' },
      ],
      note: 'Start and end go on the caption you last clicked into, marked with a dashed outline. If you haven’t clicked into one, or after Esc, they go on the caption at the playhead.',
    },
  ];

  // the skip setting, as it is when the list is opened (#909)
  const skipBy = () => {
    const keys = window.HyperaudioPlaybackKeys;
    const n = keys && typeof keys.skipSeconds === 'function' ? keys.skipSeconds() : 5;
    return n === 1 ? '1 second' : `${n} seconds`;
  };

  const toggle = () => document.getElementById('shortcuts-modal');

  // One table, a group to a tbody, so the key column is one width for all
  function render(list) {
    list.textContent = '';
    const table = document.createElement('table');
    table.className = 'shortcuts-table';
    GROUPS.forEach((group) => {
      const body = document.createElement('tbody');
      const head = document.createElement('tr');
      const th = document.createElement('th');
      th.colSpan = 2;
      th.scope = 'colgroup';
      th.className = 'shortcuts-heading';
      th.textContent = group.title;
      head.appendChild(th);
      body.appendChild(head);
      group.rows.forEach((row) => {
        const tr = document.createElement('tr');
        const keys = document.createElement('td');
        keys.className = 'shortcuts-keys';
        row.keys.forEach((combo, i) => {
          if (i > 0) keys.append(' ', row.sep || 'or', ' ');
          // a combination never breaks, a long row breaks between them
          const together = document.createElement('span');
          together.className = 'shortcuts-combo';
          combo.forEach((key, j) => {
            if (j > 0 && !IS_MAC) together.append('+');
            const kbd = document.createElement('kbd');
            kbd.textContent = key;
            together.appendChild(kbd);
          });
          keys.appendChild(together);
        });
        const text = document.createElement('td');
        text.textContent = typeof row.text === 'function' ? row.text() : row.text;
        tr.append(keys, text);
        body.appendChild(tr);
      });
      if (group.note) {
        const tr = document.createElement('tr');
        const note = document.createElement('td');
        note.colSpan = 2;
        note.className = 'shortcuts-note';
        note.textContent = group.note;
        tr.appendChild(note);
        body.appendChild(tr);
      }
      table.appendChild(body);
    });
    list.appendChild(table);
  }

  // where ? is a character, not a shortcut: a text box. The seek bar, a
  // toggle or a menu is a form control too, but types nothing, and the
  // cursor is often left on one after using the player.
  const TEXT_INPUT = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], '
    + 'input[type="url"], input[type="tel"], input[type="password"], input[type="number"]';
  const typingIn = (el) => el instanceof Element
    && (el.closest(`${TEXT_INPUT}, textarea, [contenteditable]:not([contenteditable="false"])`) !== null
      || el.isContentEditable === true);

  // another dialog, or the tour, already has the screen
  const somethingOpen = () => document.querySelector('.modal-toggle:checked, .modal.modal-open') !== null
    || document.body.classList.contains('driver-active');

  let returnFocus = null;

  function open() {
    const t = toggle();
    if (t === null || t.checked) return;
    returnFocus = document.activeElement;
    const list = document.getElementById('shortcuts-list');
    if (list !== null) render(list);   // the skip setting may have changed
    t.checked = true;
    t.dispatchEvent(new Event('change', { bubbles: true }));
    const close = document.querySelector('label[for="shortcuts-modal"]');
    if (close !== null) close.focus();
  }

  function close() {
    const t = toggle();
    if (t === null || !t.checked) return;
    t.checked = false;
    t.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function wire() {
    const list = document.getElementById('shortcuts-list');
    const t = toggle();
    if (list === null || t === null) return;
    render(list);

    // closing by any route hands focus back to where it was
    t.addEventListener('change', () => {
      if (t.checked) return;
      const back = returnFocus;
      returnFocus = null;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && t.checked) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      if (typingIn(event.target) || somethingOpen()) return;
      event.preventDefault();
      open();
    });

    const button = document.getElementById('settings-shortcuts');
    if (button !== null) {
      button.addEventListener('click', () => {
        const settings = document.getElementById('settings-modal');
        if (settings !== null) settings.checked = false;
        returnFocus = null;
        open();
      });
    }
  }

  window.HyperaudioShortcuts = Object.freeze({ open, close });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
}());
