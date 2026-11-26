/**
 * transcribe-sources.js
 * (C) The Hyperaudio Project
 * @version 1.3.56 — last changed in release 1.3.56
 * @license AGPL-3.0-only
 *
 * One source at a time in each Transcribe tab (#599). Every tab has a file
 * field and, under "Transcribe from URL instead", a URL field, and an engine
 * given both uses the file. Only the cloud tabs used to clear one when the
 * other was filled, each with its own copy of the code, so on the local tabs
 * a URL entered after a file was quietly ignored.
 *
 * Here, for every tab at once: choosing a file clears the URL, and entering
 * a URL clears the file. A URL counts as entered on its change event, when
 * the field is left or Enter is pressed, so a URL typed and deleted again
 * does not lose the file.
 *
 * A browser's file field has no way to be emptied, so a file chosen for one
 * transcription stayed in the dialog for the next. Once a transcription has
 * started, every tab's file and URL fields are emptied as the dialog closes.
 * Each engine reads its fields in its Transcribe button's click, which comes
 * before the close. The dialog is opened from script as well as by its
 * labels (File ▸ Transcribe…, Retranscribe), so the close is the moment that
 * is always seen. A start that then fails empties the fields too.
 *
 * A tab is any form holding a [data-transcribe-submit] control, its file
 * field the form's file input and its URL field the one in
 * details.url-source, so an engine added later, or a host's own, is covered
 * without being listed. The listeners are on the document because the tabs
 * are custom elements that draw their forms after this file runs.
 *
 * The cloud tabs used to clear their own fields and now rely on this file.
 */
(function () {
  'use strict';

  const SUBMIT = '[data-transcribe-submit]';

  function tabOf(element) {
    const form = element.closest('form');
    if (form === null || form.querySelector(SUBMIT) === null) return null;
    return {
      file: form.querySelector('input[type="file"]'),
      url: form.querySelector('details.url-source input[type="url"]'),
    };
  }

  // the URL field's input event is what each engine's Transcribe button
  // listens to, so it rechecks whether it has a source. A file field's change
  // event is not sent: the engines read it as a new file to put on the player.
  function emptyUrl(url, always) {
    if (url === null || (url.value === '' && always !== true)) return;
    url.value = '';
    url.dispatchEvent(new Event('input', { bubbles: true }));
  }

  document.addEventListener('change', (e) => {
    const field = e.target;
    if (!(field instanceof HTMLInputElement)) return;
    const tab = tabOf(field);
    if (tab === null) return;
    if (field === tab.file && field.files.length > 0) emptyUrl(tab.url);
    if (field === tab.url && field.value.trim() !== '' && tab.file !== null) tab.file.value = '';
  });

  let started = false;
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return;
    const control = e.target.closest(SUBMIT);
    if (control !== null && !control.classList.contains('btn-disabled')) started = true;
  }, true);

  document.addEventListener('change', (e) => {
    if (!started || !e.target || e.target.id !== 'transcribe-modal' || e.target.checked !== false) return;
    started = false;
    document.querySelectorAll('form').forEach((form) => {
      const tab = tabOf(form);
      if (tab === null) return;
      if (tab.file !== null) tab.file.value = '';
      emptyUrl(tab.url, true);   // sent even when already empty, for the file
    });
  });
})();
