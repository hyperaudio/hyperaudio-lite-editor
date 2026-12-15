/**
 * caption-history.js
 * (C) The Hyperaudio Project
 * @version 1.3.64 — last changed in release 1.3.64
 * @license AGPL-3.0-only
 *
 * Undo and redo in the Captions view (#535). The transcript's history
 * (transcript-history.js) stands down there, so a caption edit could only be
 * undone by the browser's own undo inside the box being typed in, which knew
 * nothing of insert, merge or delete, or of a time set from the playhead.
 *
 * The captions are small, so each step keeps the whole list as it was: every
 * row's In, Out, text and speakers. A step is taken just before a change,
 * and kept once the change has gone through the one door every caption edit
 * passes (makeCaptionEditorActive, which announces hyperaudioCaptionsEdited).
 * Typing in one box folds into one step until a second passes without any.
 * Undo writes the rows back as they were and goes through that door itself,
 * so the track, the downloads and the project follow.
 *
 * ⌘Z and ⌘⇧Z (Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y elsewhere) work anywhere in the
 * view except another text box, such as search. The history starts afresh
 * each time the rows are built (the view opening, captions regenerated,
 * another project), and does nothing while the editor is read-only or the
 * rows are still arriving.
 * caption-rows.js calls before() ahead of the changes it makes itself.
 *
 * Remove this file and its <script> tag, and caption edits are undone only by
 * the browser's undo in a box, as before.
 */
(function () {
  'use strict';

  const MAX = 100;
  const TYPING_FOLD = 1000;   // ms: typing in one box within this is one step
  const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');

  const display = () => document.getElementById('captions-display');
  const rows = () => {
    const root = display();
    return root === null ? [] : Array.from(root.querySelectorAll('.caption'));
  };
  const readOnly = () => document.documentElement.classList.contains('ha-readonly');
  const captionMode = () => {
    const button = document.getElementById('caption-editor-btn');
    return button !== null && button.getAttribute('aria-pressed') === 'true';
  };

  // the list as it stands, as a string: cheap to keep and to compare
  const read = () => JSON.stringify(rows().map((row) => [
    row.querySelector('.start').value,
    row.querySelector('.end').value,
    row.querySelector('textarea.lines').value,
    row.getAttribute('data-speaker') || '',
    row.getAttribute('data-speaker2') || '',
  ]));

  let undoStack = [];
  let redoStack = [];
  let pending = null;          // the list before the change in progress
  let folding = null;          // { field, at }: typing that is still one step
  let restoring = false;

  const changed = () => document.dispatchEvent(new CustomEvent('hyperaudioCaptionHistoryChanged'));

  function reset() {
    undoStack = [];
    redoStack = [];
    pending = null;
    folding = null;
    changed();
  }

  // called just before a change: keep the list as it was, once per change
  // rows still arriving (#894): a step taken now would hold only some of them
  const arriving = () => typeof window.captionRowsArriving === 'function' && window.captionRowsArriving() === true;

  function before(kind, field) {
    if (restoring || pending !== null || readOnly() || arriving() || display() === null) return;
    const now = Date.now();
    if (kind === 'typing' && folding !== null && folding.field === field && now - folding.at < TYPING_FOLD) {
      folding.at = now;
      return;   // the step this typing began is still the one to undo
    }
    folding = kind === 'typing' ? { field, at: now } : null;
    pending = read();
  }

  // the change has gone through: keep the step if it changed anything
  document.addEventListener('hyperaudioCaptionsEdited', () => {
    if (restoring) return;
    if (pending === null) {
      // folded typing: nothing new to keep, but redo no longer applies
      if (folding !== null && redoStack.length > 0) { redoStack = []; changed(); }
      return;
    }
    const was = pending;
    pending = null;
    if (was === read()) return;
    undoStack.push(was);
    if (undoStack.length > MAX) undoStack.shift();
    redoStack = [];
    changed();
  });

  // a new row, cut from the template the editor builds its rows from
  function newRow() {
    const holder = document.querySelector('#caption-template-holder');
    const template = holder === null ? null
      : new DOMParser().parseFromString(holder.innerHTML, 'text/html').querySelector('#caption-template');
    if (template === null) return null;
    const row = template.cloneNode(true);
    row.removeAttribute('id');
    return row;
  }

  function write(state) {
    const root = display();
    if (root === null) return false;
    const list = JSON.parse(state);
    let current = rows();
    while (current.length > list.length) current.pop().remove();
    while (current.length < list.length) {
      const row = newRow();
      if (row === null) return false;
      root.appendChild(row);
      current.push(row);
    }
    current.forEach((row, i) => {
      const [start, end, lines, speaker, speaker2] = list[i];
      row.querySelector('.start').value = start;
      row.querySelector('.end').value = end;
      row.querySelector('textarea.lines').value = lines;
      if (speaker !== '') row.setAttribute('data-speaker', speaker); else row.removeAttribute('data-speaker');
      if (speaker2 !== '') row.setAttribute('data-speaker2', speaker2); else row.removeAttribute('data-speaker2');
    });
    restoring = true;
    try {
      if (typeof window.captionChange === 'function') window.captionChange();
      // the copy the view is rebuilt from is refreshed by a change event,
      // which writing values doesn't fire: without it, leaving the view and
      // coming back brought the undone edit back
      root.dispatchEvent(new Event('change', { bubbles: true }));
    } finally {
      restoring = false;
    }
    return true;
  }

  function step(from, to) {
    if (from.length === 0 || readOnly() || arriving() || display() === null) return false;
    pending = null;
    folding = null;
    const now = read();
    const state = from.pop();
    if (!write(state)) { from.push(state); return false; }
    to.push(now);
    changed();
    return true;
  }
  const undo = () => step(undoStack, redoStack);
  const redo = () => step(redoStack, undoStack);

  // typing, pasting, cutting and dropping in a row
  document.addEventListener('beforeinput', (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('#captions-display .caption') === null) return;
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      event.preventDefault();
      // WebKit keeps one undo list for the whole page, so ⌘Z in the search
      // box also sends a caption this event, though the cursor is elsewhere.
      // Only from a caption, by the browser's menu, does ours do it instead.
      const focus = document.activeElement;
      if (focus === null || focus.closest('#captions-display .caption') === null) return;
      if (event.inputType === 'historyUndo') undo(); else redo();
      return;
    }
    before('typing', target);
  }, true);

  const action = (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
    if (IS_MAC ? !event.metaKey : !event.ctrlKey) return null;
    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    if (key === 'y' && !IS_MAC && !event.shiftKey) return 'redo';
    return null;
  };
  document.addEventListener('keydown', (event) => {
    const act = action(event);
    if (act === null || !captionMode() || display() === null || event.isComposing) return;
    const target = event.target;
    // another text box keeps its own undo: search, replace, a dialog's field
    if (target instanceof Element && target.closest('#captions-display') === null
        && target.matches('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    if (act === 'undo') undo(); else redo();
  }, true);

  // afresh whenever the rows are built: the view opening, captions being
  // regenerated from either place that does it, and another project
  document.addEventListener('hyperaudioCaptionRowsBuilt', reset);
  document.addEventListener('hyperaudioInit', reset);
  document.addEventListener('hyperaudioDocumentIdentityChanged', reset);

  window.captionHistory = Object.freeze({
    before,
    undo,
    redo,
    canUndo: () => undoStack.length > 0 && !readOnly(),
    canRedo: () => redoStack.length > 0 && !readOnly(),
    reset,
  });
}());
