/* Extracted verbatim from index.html (#334) — loaded as a classic script in the same document order. */

  // Show the app version (from <meta name="version">) in the info modal, so a
  // bug report can say exactly which build it is — including a stale cached one.
  {
    const versionMeta = document.querySelector('meta[name="version"]');
    const versionOut = document.getElementById('app-version');
    if (versionMeta !== null && versionOut !== null) {
      versionOut.textContent = `Editor v${versionMeta.content}`;
    }
  }

  // Populates the Transcription section of the info modal. Called by the
  // transcription modules (Whisper, Deepgram) when a transcription completes.
  function setTranscriptionInfo(info) {
    const container = document.getElementById("transcription-info");
    if (container === null) {
      return;
    }
    const rows = [];
    if (info.service) rows.push(["Service", info.service]);
    if (info.model) rows.push(["Model", info.model]);
    if (info.language) rows.push(["Language", info.language]);
    if (info.device) rows.push(["Processing", info.device]);
    if (typeof info.seconds === "number") {
      const minutes = Math.floor(info.seconds / 60);
      const seconds = Math.round(info.seconds % 60);
      rows.push(["Time taken", minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`]);
    }
    const cost = formatEstimatedCost(info.audioSeconds, info.rateUsdPerMinute);
    if (cost !== null) rows.push(["Estimated cost", cost]);
    const timing = formatUnreliableTiming(info.unreliableTiming);
    if (timing !== null) rows.push(["Timing", timing]);
    // as text: a value can come from an imported file, such as the language
    // in a Deepgram JSON file, and is never markup
    container.textContent = "";
    rows.forEach(([label, value]) => {
      const p = document.createElement("p");
      const strong = document.createElement("strong");
      strong.textContent = `${label}:`;
      p.append(strong, ` ${value}`);
      container.appendChild(p);
    });
  }

  // Where a transcript's word times cannot be right (squeezedRanges in
  // js/converters/transcript-words.js): the stretches as clock ranges, for
  // the Timing row of Project info. Null when there are none, and when the
  // value is not a list of such stretches, since a reopened project's
  // provenance is file data. Built from numbers only, never from text in it.
  function formatUnreliableTiming(ranges) {
    if (!Array.isArray(ranges)) return null;
    const sound = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
    const stretches = ranges.filter((r) => r && sound(r.start) && sound(r.end) && r.end >= r.start);
    if (stretches.length === 0) return null;
    const clock = (seconds) => {
      const whole = Math.floor(seconds);
      const h = Math.floor(whole / 3600);
      const m = Math.floor((whole % 3600) / 60);
      const s = whole % 60;
      return (h > 0 ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(s).padStart(2, "0");
    };
    const spans = stretches.map((r) => `${clock(r.start)}–${clock(r.end)}`);
    const list = spans.length === 1 ? spans[0] : spans.slice(0, -1).join(", ") + " and " + spans[spans.length - 1];
    return `Unreliable around ${list} (the words there are timed too close together to have been spoken)`;
  }

  // What a cloud run cost (#780), estimated from the audio the service said it
  // billed and the per-minute rate the engine knows for its model. The
  // router never reports the real charge, so this is arithmetic, named as
  // such, and the rate is shown so it can be checked against the bill.
  // Null when either number is missing, and the row stays away.
  function formatEstimatedCost(audioSeconds, rateUsdPerMinute) {
    if (typeof audioSeconds !== "number" || !Number.isFinite(audioSeconds) || audioSeconds <= 0) return null;
    if (typeof rateUsdPerMinute !== "number" || !Number.isFinite(rateUsdPerMinute) || rateUsdPerMinute <= 0) return null;
    const cost = (audioSeconds / 60) * rateUsdPerMinute;
    const shown = cost >= 1 ? cost.toFixed(2) : String(Number(cost.toPrecision(2)));
    return `$${shown} ($${String(rateUsdPerMinute)} per minute of audio)`;
  }

  // A media link field reads as pasted (#782). A single-line field scrolls to
  // the caret after a paste, so a long address showed only its file name and
  // looked as if that was all that had been accepted. After a paste into a
  // field marked media-link the caret goes back to the start, which scrolls
  // the field there, once the pasted text is in. Typing is left alone.
  document.addEventListener("paste", (event) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.classList.contains("media-link")) return;
    requestAnimationFrame(() => {
      try { field.setSelectionRange(0, 0); field.scrollLeft = 0; } catch (e) { /* a field type with no selection */ }
    });
  });

  // While a transcription is in flight the transcript container holds loader
  // markup, not a transcript – typing into it would be silently destroyed
  // when the result lands. Transcription modules call this around their work.
  // Re-picking the SAME file fires no change event unless the input's value
  // is cleared first — so retrying a transcription after an interruption (or
  // transcribing the same file twice) was a silent no-op (#525). Clearing on
  // click makes every pick fire. Wired centrally for the engines' file
  // inputs; the same trick the project-open input has always used.
  ['#file-input', '#parakeet-file-input', '#deepgram-file', '#assemblyai-file', '#parakeet-hf-file', '#more-languages-file', '#tinyasr-file']
    .forEach((selector) => {
      const el = document.querySelector(selector);
      if (el !== null) el.addEventListener('click', () => { el.value = ''; });
    });

  // A card in the transcript area — a loader, or an error — is a message, not
  // a document (#628). The engines each hand-rolled their own and painted it
  // straight into the editable transcript: after a failure `setTranscriptBusy`
  // has just restored contenteditable, so the error was typeable, and any
  // keystroke in it scheduled an autosave that wrote the card over the open
  // project's transcript. Painting through here marks the card
  // contenteditable="false" and tags it, which the capture path reads.
  function showTranscriptNotice(html) {
    leaveCaptionsView();
    const transcript = document.getElementById("hypertranscript");
    if (transcript === null) {
      return;
    }
    transcript.innerHTML =
      '<div data-transcript-notice="1" contenteditable="false">' + html + '</div>';
  }

  function setTranscriptBusy(busy) {
    if (busy === true) leaveCaptionsView();
    const transcript = document.getElementById("hypertranscript");
    if (transcript === null) {
      return;
    }
    transcript.setAttribute("contenteditable", String(!busy));
    if (busy) {
      transcript.setAttribute("aria-busy", "true");
    } else {
      transcript.removeAttribute("aria-busy");
      // a tab that does not own the project stays read-only (#653)
      if (typeof window.hyperaudioApplyReadOnly === 'function') window.hyperaudioApplyReadOnly();
    }
  }


  // the HTML download link is rebuilt on click when the transcript changed (#734)
  let downloadHtmlStale = true;
  document.addEventListener('DOMContentLoaded', () => {
    const link = document.getElementById('download-html');
    if (link === null) return;
    const build = () => {
      if (!downloadHtmlStale) return;
      const root = document.getElementById('hypertranscript');
      if (root === null) return;
      const html = typeof serializeTranscriptHtml === 'function'
        ? serializeTranscriptHtml(root) : root.innerHTML.replace(/ class=".*?"/g, '');
      link.setAttribute('href', 'data:text/html,' + encodeURIComponent(html));
      downloadHtmlStale = false;
    };
    // before the click's default action reads the href: mousedown for a
    // pointer, keydown for Enter, and click itself as the last word
    ['mousedown', 'keydown', 'click'].forEach((type) => link.addEventListener(type, build, true));
    // any edit makes it stale; the settle pass says so too, for edits it makes itself
    document.addEventListener('input', (e) => {
      if (e.target && e.target.closest && e.target.closest('#hypertranscript') !== null) {
        downloadHtmlStale = true;
        captionsBehindTranscript = true;
      }
    }, true);
  });
  let updateCaptionsFromTranscript = true;
  // The transcript has been edited since the captions were last built from it
  // (#874). Typing, pasting and Find and replace all set it, and the settle
  // pass rebuilds the captions while it is set, even once the transcript has
  // lost the cursor: clicking away straight after an edit used to skip the
  // rebuild, leaving the captions without the edit.
  let captionsBehindTranscript = false;
  // whether the captions follow the transcript, or were edited or imported:
  // the media export asks before cutting struck words from the latter (#876)
  window.hyperaudioCaptionsFollowTranscript = () => updateCaptionsFromTranscript === true;
  let captionMode = false; // used to detect whether we need to sanitise amongst other things
  let transcriptRequiresInit = false; // to know whether a transcript has been loaded while in captionMode and so not initialised
  const transcriptInputWired = new WeakSet(); // the transcript elements whose input/blur listeners are attached (#675)

  function mutateTranscript(fn, origin, foldPolicy, captureHistory, scopes) {
    if (window.transcriptGateway && typeof window.transcriptGateway.mutate === 'function') {
      return window.transcriptGateway.mutate(fn, {
        origin,
        foldPolicy,
        captureHistory: captureHistory !== false,
        scopes,
      });
    }
    return fn();
  }

  // (The #captionsource-alert wiring lived here until #506 — the divergence
  // warning now rides the shared dialog chassis, raised from editor-main.)

  // The listeners below are on the document, for events from inside the
  // transcript (#882): the Captions view copies the transcript and going back
  // puts the copy on the page, and a copy has no listeners of its own.
  // A text node can be the target too, so its element is looked at.
  const fromTranscript = (e) => {
    const t = e.target && e.target.nodeType === 3 ? e.target.parentElement : e.target;
    return t instanceof Element && t.closest('#hypertranscript') !== null;
  };

  // The transcript is time-aligned speech, not a rich-text document: a word is a
  // <span data-m data-d> and the model carries no formatting. But #hypertranscript
  // is a plain contenteditable, so the browser's own formatting commands applied
  // anyway — ⌘B wrapped the selected word spans in <b>, which the writer then
  // flattened away on save, silently losing what the user had just applied.
  //
  // Suppress the whole family rather than named shortcuts. beforeinput (not
  // keydown) is the hook that catches every route into it — keyboard, the
  // right-click menu, and the macOS Format/Edit menu bar — and inputType tells us
  // which operation it is. Every format* type either injects an element or sets a
  // style the transcript doesn't model, formatRemove included: nothing gets in, so
  // there is nothing to clear (anything that does arrive — legacy files, or a
  // paste per #487 — is flattened by the writer anyway).
  //
  // The editor's OWN strikethrough (redaction) sets span.style programmatically
  // and never goes through either hook, so it is unaffected.
  //
  // Two hooks, because neither covers the ground alone:
  //  - keydown stops ⌘/Ctrl+B/I/U, which is how this is actually reached (no UI
  //    offers it). Deterministic, and the only route testable in our headless
  //    Chromium, where the shortcut is otherwise inert.
  //  - beforeinput catches format* from routes that raise it instead — a menu
  //    bar, a context menu — and covers types no shortcut has. Measured caveat:
  //    document.execCommand('bold') raises NO beforeinput in Chromium, so this
  //    is not a general "no formatting can ever appear" guarantee; it closes the
  //    user-reachable routes. Markup that still gets in (legacy files, a paste
  //    per #487) is flattened by the writer on save.
  document.addEventListener('keydown', function (e) {
    if (!fromTranscript(e)) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && /^[biu]$/i.test(e.key)) {
      e.preventDefault();
    }
  });

  document.addEventListener('beforeinput', function (e) {
    if (!fromTranscript(e)) return;
    if (typeof e.inputType === 'string' && e.inputType.startsWith('format')) {
      e.preventDefault();
    }
  });

  // Paste the clipboard's PLAIN text as plain text (#487). insertHTML parsed it
  // as markup, so anything between < and > became an element instead of
  // characters: pasting the literal "<inaudible>" produced an empty <inaudible>
  // element and the word rendered as nothing — silently destroyed, and absent
  // from the saved JSON. insertText inserts characters, so angle brackets
  // survive as text (the invariant transcript-serializer.js already documents
  // for words like "<inaudible>", #406/#409), and it still participates in
  // native contenteditable undo, which matters until #400 owns undo itself.
  //
  // The "&nbsp;" replacement that stood here was a no-op — it discarded its
  // return value, and plain-text clipboard content carries U+00A0 rather than
  // that literal string. It was guarding against insertHTML decoding a pasted
  // "&nbsp;" into a space, which insertText cannot do. normalizeTranscriptSpans
  // converts real nbsp characters on the next pass either way (#339).
  document.addEventListener("paste", function(e) {
    if (!fromTranscript(e)) return;
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    document.execCommand("insertText", false, text);
  });

  window.document.addEventListener('hyperaudioInit', hyperaudio, false);
  window.document.addEventListener('hyperaudioGenerateCaptionsFromTranscript', hyperaudioGenerateCaptionsFromTranscript, false);
  let hyperaudioTemplate = "";

  fetch('hyperaudio-template.html?v=1.3.13') // bump with the template — an unversioned fetch served stale copies from the browser cache
  .then(function(response) {
      // When the page is loaded convert it to text
      return response.text()
  })
  .then(function(html) {
    hyperaudioTemplate = html;
  })
  .catch(function(err) {
      console.log('Failed to fetch page: ', err);
  });

  // Interactive-transcript export dialog. The exported page links the media by a
  // RELATIVE path (or its URL), never the session-only blob: URL — so, saved
  // next to the media file, it plays and stays interactive (the template already
  // loads the hyperaudio-lite lib from CDN and boots it). The user confirms the
  // media reference because a freshly-uploaded file's real name isn't retained.
  {
    const iaModal = document.getElementById('interactive-export-modal');
    const iaInput = document.getElementById('interactive-media-filename');
    const iaDownload = document.getElementById('interactive-export-download');

    // Best media reference to link in the exported interactive transcript, for the
    // CURRENT media. A plain remote URL is usable directly from the player src; but
    // a local upload (blob:) and an HLS source (blob: MediaSource) carry no usable
    // URL, so those paths stamp the real reference on #hyperplayer.dataset.mediaRef
    // (the filename for a local file, the original URL for remote/HLS — set by the
    // local-file capture below and by attachMediaPlayback in hls-source.js). Prefer
    // the http(s) src when present so a fresh remote URL always wins over a stale
    // ref; otherwise use the stamped ref.
    const guessMediaSrc = () => {
      const player = document.querySelector('#hyperplayer');
      const src = player ? player.src : '';
      if (/^https?:/i.test(src)) return src;
      return (player && player.dataset.mediaRef) || '';
    };

    // Record the real filename of a locally-loaded media file (a blob: URL carries
    // no name). Read centrally from any media file input; import inputs (JSON/SRT/
    // VTT) are skipped by the media check.
    const MEDIA_EXTENSION = /\.(mp4|webm|ogv|ogg|mov|m4v|mkv|mp3|m4a|wav|aac|flac|opus)$/i;
    document.addEventListener('change', (e) => {
      const input = e.target;
      if (!input || input.type !== 'file' || !input.files || input.files.length === 0) return;
      const file = input.files[0];
      const isMedia = /^(audio|video)\//i.test(file.type || '') || MEDIA_EXTENSION.test(file.name);
      if (!isMedia) return;
      const player = document.querySelector('#hyperplayer');
      if (player) player.dataset.mediaRef = file.name;
    }, true);

    if (iaModal !== null && iaInput !== null) {
      // Refresh the field to the current media every time the dialog opens, so a
      // value left over from a previous clip (or a name typed and abandoned) can
      // never be exported by mistake — the field always reflects what's loaded now.
      // ...and say what this export does with cuts (#608). It references the
      // ORIGINAL media, so struck-out speech is still audible in it — and,
      // since #605, shown struck in the transcript that travels with it. Only
      // when something is actually struck: a note about nothing teaches people
      // to skip notes.
      const cutsNote = document.getElementById('interactive-cuts-note');
      const struckCount = () => document.querySelectorAll(
        '#hypertranscript [data-m][style*="line-through"]',
      ).length;
      iaModal.addEventListener('change', () => {
        if (iaModal.checked) {
          iaInput.value = guessMediaSrc();
          if (cutsNote !== null) {
            const n = struckCount();
            cutsNote.style.display = n > 0 ? '' : 'none';
            cutsNote.textContent = n > 0
              ? 'This page links your original media, so anything struck out is still in it — and stays struck in the transcript. To share a version with the cuts applied, use Export media and choose Edited media.'
              : '';
          }
        }
      });
    }

    if (iaDownload !== null && iaInput !== null) {
      iaDownload.addEventListener('click', async () => {
        const typed = iaInput.value.trim();
        if (typed === '') { iaInput.focus(); return; }
        // A bare filename is a path segment in the exported page, so it gets
        // the same sanitising as the files the media exporter writes (#560)
        // — spaces and hostile characters out, no percent-encoding needed.
        // A URL the user typed is theirs: left exactly as entered.
        const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(typed) || typed.startsWith('//');
        const mediaSrc = (!isUrl && typeof window.safeExportName === 'function')
          ? (() => {
            const dot = typed.lastIndexOf('.');
            const stem = dot > 0 ? typed.slice(0, dot) : typed;
            const ext = dot > 0 ? typed.slice(dot) : '';
            return window.safeExportName(stem, 'media') + ext.replace(/\s+/g, '');
          })()
          : typed;
        // Captions travel as a FILE, never inlined (#581): a data: URL carries
        // a percent-encoded copy of the whole track inside the HTML, and no
        // data: URL can express the <track srclang> per language that
        // translations need. The page was never self-contained anyway — its
        // media sits beside it.
        const save = window.HyperaudioSave;
        const vtt = (save && typeof save.getCaptionsVtt === 'function') ? save.getCaptionsVtt() : '';
        const baseName = (typeof window.safeExportName === 'function'
          ? window.safeExportName((save && save.getProjectTitle && save.getProjectTitle()) || '', 'interactive')
          : 'interactive').replace(/\.[a-z0-9]+$/i, '');
        const vttName = baseName + '.vtt';
        // function replacements so a literal $ in the transcript/filename isn't
        // treated as a replacement pattern
        const inner = typeof serializeTranscriptHtml === 'function'
          ? serializeTranscriptHtml(document.querySelector('#hypertranscript'))
          : getTranscriptData();
        // The media and captions references sit inside src="…" in the page, so
        // they are escaped there: an address kept as typed (or an HLS address)
        // could otherwise carry a quote that ends the attribute
        const attr = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
          .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        let html = hyperaudioTemplate
          .replace('{hypertranscript}', () => inner)
          .replace('{sourcemedia}', () => attr(mediaSrc))
          .replace('{sourcevtt}', () => (vtt !== '' ? attr(vttName) : ''));
        if (vtt === '') html = html.replace(/<track[^>]*>/i, '');
        // the project's title in the tab, the unfurl and on the page (#563) —
        // the same filler the media-export route uses, so both agree
        if (typeof window.fillExportIdentity === 'function') {
          html = window.fillExportIdentity(html, inner);
        }
        // With captions the page and its .vtt travel together in ONE archive:
        // two separate downloads would let the browser de-duplicate the second
        // to "name (1).vtt" and silently break the page's reference. Without
        // captions there is nothing to pair, so a single HTML file as before.
        let blob;
        let filename;
        if (vtt !== '') {
          try {
            const JSZipImpl = await window.HyperaudioSave.loadJSZip();
            const zip = new JSZipImpl();
            const folder = zip.folder(baseName);
            folder.file(baseName + '-transcript.html', html);
            folder.file(vttName, vtt);
            blob = await zip.generateAsync({ type: 'blob' });
            filename = baseName + '.zip';
          } catch (e) {
            console.warn('interactive export: could not package the captions, downloading the page alone', e);
            blob = new Blob([html.replace(/<track[^>]*>/i, '')], { type: 'text/html' });
            filename = baseName + '-transcript.html';
          }
        } else {
          blob = new Blob([html], { type: 'text/html' });
          filename = baseName + '-transcript.html';
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        if (iaModal !== null) iaModal.checked = false;
      });
    }
  }

  /* ----------------------------------------------------------- */

  let transcriptCache = null;
  let captionCache = null;

  // A new transcript was just created with no captions of its own
  // (transcribe / JSON import / SRT-VTT import) — discard any cached caption
  // editor so the next entry rebuilds from the fresh transcript. Caption
  // edits otherwise persist; localStorage load manages its own cache.
  window.document.addEventListener('hyperaudioInit', () => {
    captionCache = null;
    // A fresh transcript just landed: its machine captions ARE
    // transcript-derived, so caption sync defaults ON. Nothing reset this
    // before, so a new transcription INHERITED the flag from whatever was
    // open previously — after any project with curated captions, edits to
    // the new transcript updated neither the video captions nor the caption
    // editor. Importers that carry curated captions (VTT/SRT) set the flag
    // false AFTER dispatching this event, and the project-open path applies
    // saved options without firing it at all.
    updateCaptionsFromTranscript = true;
    captionsBehindTranscript = false;
  }, false);

  // Segmented view switch (transcript/captions): both segments stay clickable
  // and the active one is marked by the track's thumb + aria-pressed rather
  // than disabled.
  // Clicking the active segment is a no-op — the transcription engines rely on
  // that when they force transcript view by clicking #transcript-editor-btn.
  const transcriptViewBtn = document.querySelector('#transcript-editor-btn');
  const captionViewBtn = document.querySelector('#caption-editor-btn');

  function reflectViewSwitch() {
    document.querySelector('#view-switch').classList.toggle('captions-active', captionMode === true);
    captionViewBtn.setAttribute('aria-pressed', String(captionMode === true));
    transcriptViewBtn.setAttribute('aria-pressed', String(captionMode !== true));
  }

  captionViewBtn.addEventListener('click', () => {
    if (captionMode === true) return;
    // a transcript on its way has nothing to caption (#787): the loader is
    // in #hypertranscript, which this view would take off the page, and the
    // engine writes its result there when it finishes
    const busyTranscript = document.getElementById('hypertranscript');
    if (busyTranscript !== null && busyTranscript.getAttribute('aria-busy') === 'true') return;
    let holder = document.querySelector('.transcript-holder');
    transcriptCache = holder.cloneNode(true);
    captionMode = true;
    reflectViewSwitch();
    // A long transcript takes a few seconds to build into caption rows, with
    // the page frozen until it's done (#894). Say so first, and build once
    // the message has been drawn. A short one is built straight away.
    const pending = ++captionBuildToken;
    if (transcriptCache.querySelectorAll('[data-m]').length < CAPTION_BUILD_DEFER_WORDS) {
      buildCaptionsView();
      return;
    }
    holder.innerHTML = '<p class="captions-loading" role="status">Loading captions…</p>';
    requestAnimationFrame(() => setTimeout(() => {
      // Left again, or opened again, before the build started
      if (pending !== captionBuildToken || captionMode !== true) return;
      buildCaptionsView();
    }, 0));
  });

  let captionBuildToken = 0;
  const CAPTION_BUILD_DEFER_WORDS = 5000;

  function buildCaptionsView() {
    // Captions that follow the transcript are rebuilt from it, so the view
    // shows its latest edits. Imported or hand-edited captions are only drawn
    // from their saved rows (#873): a rebuild here also wrote the player's
    // track and the WebVTT and SRT links, replacing those captions with the
    // transcript's while the rows still showed them.
    if (updateCaptionsFromTranscript === false && typeof captionCache === 'string' && captionCache !== '') {
      populateCaptionEditor(null);
    } else {
      hyperaudioGenerateCaptionsFromTranscript();
    }
    // The divergence warning (#506), raised where it's relevant: entering the
    // caption editor while the captions are curated. It rides the shared
    // dialog chassis — the old absolute-positioned alert silently ate clicks
    // on the caption rows underneath it. Only the explicit button press
    // persists the "don't tell me again" choice; OK/✕/Escape acknowledge.
    if (updateCaptionsFromTranscript === false
        && localStorage.getItem('noCaptionAlert') !== 'true'
        && window.HyperaudioSave && typeof window.HyperaudioSave.dialog === 'function') {
      window.HyperaudioSave.dialog(
        'These captions may differ from the transcript. You can re-generate captions from the transcript below.',
        {
          title: 'Captions have been edited',
          warning: true,
          confirmLabel: 'OK',
          cancelLabel: "Don't tell me again",
          dismissResult: true,
        }
      ).then((result) => {
        if (result === false) localStorage.setItem('noCaptionAlert', 'true');
      });
    }
  }

  transcriptViewBtn.addEventListener('click', () => {
    if (captionMode !== true) return;
    restoreTranscript();
    captionMode = false;
    if (transcriptRequiresInit === true) {
      hyperaudio();
      transcriptRequiresInit = false;
    }
    if (window.transcriptMaintenance) {
      window.transcriptMaintenance.schedule('sanitise');
    }
    if (window.transcriptReconciliation) {
      window.transcriptReconciliation.schedule('sanitise-settle');
    }
    reflectViewSwitch();
  });

  // Engines paint their loader and their result into #hypertranscript, which
  // the captions view takes off the page (#787). Every engine used to click
  // the transcript button first, and one that followed the written contract
  // without the click got no loader and threw on completion. The leaving is
  // done here now, for showTranscriptNotice and setTranscriptBusy(true), and
  // the project library calls it before it reads the loader.
  function leaveCaptionsView() {
    if (captionMode !== true) return;
    const back = document.getElementById('transcript-editor-btn');
    if (back !== null) back.click();
  }

  // Click a word to move the playhead there (#797), while the media is paused.
  // A setting, on by default: people arrive expecting it from other transcript
  // editors. The pause-and-fix habit (pause, click a word a few seconds back,
  // fix it, play) is the reason it can be turned off, since play then resumes
  // from the fixed word. While the media plays a click only places the caret,
  // so editing behind the playhead is untouched. It never starts playback:
  // that stays with the double-click setting. A drag that ends on a word is a
  // selection, not a click, and the second click of a double-click is the
  // library's.
  document.addEventListener('click', (e) => {
    if (e.detail > 1 || !(e.target instanceof Element)) return;
    const word = e.target.closest('#hypertranscript span[data-m]:not(.speaker)');
    if (word === null) return;
    if (!window.HyperaudioSettings || window.HyperaudioSettings.get('clickMovesPlayhead') !== true) return;
    const player = document.getElementById('hyperplayer');
    if (player === null || player.paused !== true) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const secs = parseInt(word.getAttribute('data-m'), 10) / 1000;
    if (isNaN(secs)) return;
    player.currentTime = secs;
    const inst = window.hyperaudioInstance;
    if (inst && typeof inst.clearActiveClasses === 'function') inst.clearActiveClasses();
    if (inst && typeof inst.updateTranscriptVisualState === 'function') inst.updateTranscriptVisualState(secs);
    word.classList.add('active');
    if (word.parentNode) word.parentNode.classList.add('active');
  });

  // A double-click that plays from a word selects nothing (#804). With the
  // double-click-to-play setting on, the gesture means "play from here", and
  // the word it used to select as well brought up the selection bar and hid
  // the word under the selection colour. The current word's underline now
  // marks it instead. With the setting off, a double-click selects its word
  // as before. The second press's default is what makes the selection, so
  // only that is cancelled: the double-click itself still reaches the player.
  document.addEventListener('mousedown', (e) => {
    if (e.detail !== 2 || e.button !== 0 || !(e.target instanceof Element)) return;
    if (e.target.closest('#hypertranscript span[data-m]:not(.speaker)') === null) return;
    if (!window.HyperaudioSettings || window.HyperaudioSettings.get('playOnDoubleClick') !== true) return;
    e.preventDefault();
  }, true);

  // Enter in a transcribe form (#802). The tabs start through labels, not
  // submit buttons, so a form whose only text field is the URL field (Whisper,
  // Parakeet) submits natively on Enter and reloads the page, dialog and
  // address gone. The cloud forms have a key field as well, which stops the
  // browser's implicit submission, but the rule is the same for all five and
  // for a host's own dialog: Enter does what the tab's start control does,
  // and nothing when that control is disabled. The forms carry novalidate so
  // the URL type (#799) never shows a validation bubble on the way.
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const control = form.querySelector('[data-transcribe-submit]');
    if (control === null) return;
    e.preventDefault();
    // a real submit button as the control (a host's choice) has already had
    // its click when it is the submitter: clicking it again would loop
    if (e.submitter === control) return;
    if (!control.classList.contains('btn-disabled')) control.click();
  });


  /* ----------------------------------------------------------- */

  // --- Transcript span normalization (modular; set WORD_SPLIT_TIMING=false to
  // disable the split/merge/reflow timing repairs) ---------------------------
  // Top-level so BOTH the blur handler and the debounced sanitise pass can run
  // it — editing + clicking words to seek doesn't always fire a blur, so the
  // debounced pass keeps the spans (and the player's word index) correct
  // mid-edit too (#394).
  const WORD_SPLIT_TIMING = true;

  // Skip normalization while an IME composition is in flight — rewriting the
  // text nodes under an active composition (CJK etc.) breaks it. The skipped
  // pass simply happens on the next keyup/blur.
  let imeComposing = false;
  document.addEventListener('compositionstart', () => { imeComposing = true; });
  document.addEventListener('compositionend', () => {
    imeComposing = false;
    if (window.transcriptMaintenance) {
      window.transcriptMaintenance.schedule('sanitise');
    }
    if (window.transcriptReconciliation) {
      window.transcriptReconciliation.schedule('sanitise-settle');
    }
  });

  // Estimate syllables from contiguous vowel groups (Latin-script heuristic);
  // floored at 1 so every part carries weight.
  function estimateSyllables(token) {
    const groups = token.toLowerCase().match(/[aeiouyàáâäãèéêëìíîïòóôöõùúûüýÿ]+/g);
    return Math.max(1, groups ? groups.length : 1);
  }

  // Split one multi-word span into per-word spans, dividing the original
  // duration by syllable weight (last part absorbs the rounding remainder).
  function splitWordSpan(span) {
    const tokens = span.textContent.split(/\s+/).filter((t) => t.length > 0);
    if (tokens.length < 2) return;
    const m = parseInt(span.getAttribute('data-m'), 10) || 0;
    const d = parseInt(span.getAttribute('data-d'), 10) || 0;
    const weights = tokens.map(estimateSyllables);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const frag = document.createDocumentFragment();
    let start = m;
    let allocated = 0;
    for (let i = 0; i < tokens.length; i++) {
      const dur = i === tokens.length - 1
        ? Math.max(0, d - allocated)
        : Math.round((d * weights[i]) / totalWeight);
      allocated += dur;
      const part = span.cloneNode(false);
      part.setAttribute('data-m', String(start));
      part.setAttribute('data-d', String(dur));
      part.textContent = tokens[i] + ' ';
      frag.appendChild(part);
      start += dur;
    }
    span.replaceWith(frag);
  }

  // --- Caret preservation across normalization -------------------------------
  // The span repairs rewrite text nodes (textContent =, replaceWith), which
  // destroys the browser's selection anchor — mid-edit the caret jumped to the
  // start of the joined/split word. All the passes preserve the transcript's
  // character CONTENT though, so the caret can be saved as an absolute
  // character offset and re-resolved onto whatever nodes exist afterwards.
  // Both endpoints are saved so a non-collapsed SELECTION (e.g. words selected
  // for striking) survives too, not just a caret.
  function saveCaretOffset(root) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const measure = (container, offset) => {
      const pre = document.createRange();
      pre.selectNodeContents(root);
      pre.setEnd(container, offset);
      return pre.toString().length;
    };
    // The caret's containing block, because an absolute offset is AMBIGUOUS
    // exactly at a paragraph boundary (#530): right after Enter, 'start of
    // the new <p>' and 'end of the previous <p>' are the same character
    // count — Range.toString() emits nothing between blocks the split left
    // adjacent. Recording which <p> held the caret lets restore pick the
    // right side; without it the debounced pass yanked a freshly-placed
    // caret back to the end of the paragraph above.
    const blockOf = (container) => {
      const el = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
      const block = el !== null ? el.closest('p') : null;
      return block !== null ? Array.prototype.indexOf.call(root.querySelectorAll('p'), block) : -1;
    };
    return {
      start: measure(range.startContainer, range.startOffset),
      startBlock: blockOf(range.startContainer),
      end: range.collapsed ? null : measure(range.endContainer, range.endOffset),
      endBlock: range.collapsed ? null : blockOf(range.endContainer),
    };
  }

  // Resolve an absolute character offset back to a (text node, offset) pair;
  // clamps past-the-end to the final position.
  function resolveCharOffset(root, chars, preferredBlock) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const paragraphs = root.querySelectorAll('p');
    const blockOf = (n) => {
      const block = n.parentElement !== null ? n.parentElement.closest('p') : null;
      return block !== null ? Array.prototype.indexOf.call(paragraphs, block) : -1;
    };
    let node;
    let last = null;
    let remaining = chars;
    while ((node = walker.nextNode())) {
      if (remaining <= node.nodeValue.length) {
        // Exactly at this node's end, the same offset also describes the
        // start of the NEXT text node — a different position when a block
        // boundary sits between them (#530). The saved block says which side
        // the caret was really on; only cross the boundary when it says so.
        if (remaining === node.nodeValue.length
            && preferredBlock !== undefined && preferredBlock !== -1
            && blockOf(node) !== preferredBlock) {
          let ahead = walker.nextNode();
          while (ahead !== null && ahead.nodeValue.length === 0) ahead = walker.nextNode();
          if (ahead !== null && blockOf(ahead) === preferredBlock) {
            return { node: ahead, offset: 0 };
          }
        }
        return { node, offset: remaining };
      }
      remaining -= node.nodeValue.length;
      last = node;
    }
    return last ? { node: last, offset: last.nodeValue.length } : null;
  }

  function restoreCaretOffset(root, saved) {
    const start = resolveCharOffset(root, saved.start, saved.startBlock);
    if (start === null) return;
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    if (saved.end !== null) {
      const end = resolveCharOffset(root, saved.end, saved.endBlock);
      if (end !== null) range.setEnd(end.node, end.offset);
    } else {
      range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Scrub contenteditable artifacts (#415): WebKit injects inline styles
  // (font-size etc.) on paste/splits, plus style-only wrapper spans with no
  // data-m — all of which persisted into exports and confused downstream
  // consumers. Only two inline styles are FUNCTIONAL on transcript spans:
  // line-through (the strikeout/cut model) and display on speaker labels (the
  // Speakers toggle). Preserve those, drop everything else, and unwrap
  // non-data-m wrapper spans so their text folds back into the flow.
  // Returns whether any span was UNWRAPPED — the one scrub action that moves
  // the caret's text node, so callers know the selection may need restoring
  // (#511). The style strip touches attributes only and cannot move a caret.
  function hasUnsupportedTranscriptStyle(span) {
    return Array.from(span.style).some((property) => {
      if (property === 'display' && span.classList.contains('speaker')) return false;
      if (property === 'text-decoration'
          && span.style.textDecoration.includes('line-through')) return false;
      return true;
    });
  }

  function scrubEditingArtifacts(root) {
    root.querySelectorAll('span[style]').forEach((span) => {
      if (!hasUnsupportedTranscriptStyle(span)) return;
      const display = span.classList.contains('speaker') ? span.style.display : '';
      const struck = (span.style.textDecoration || '').includes('line-through');
      span.removeAttribute('style');
      if (display) span.style.display = display;
      if (struck) span.style.textDecoration = 'line-through';
    });
    let unwrapped = false;
    root.querySelectorAll('span:not([data-m])').forEach((span) => {
      if (span.classList.contains('speaker')) return;
      span.replaceWith(...span.childNodes);
      unwrapped = true;
    });
    return unwrapped;
  }

  // Spans containing a bracket belong to the SPEAKER machinery, not word
  // normalization (#416): "[Maria] The " must survive until sanitise's speaker
  // pass extracts the label — splitting it first turns "[Maria] " into a plain
  // word span (starts-with-[ AND ends-with-], which the extraction branch
  // skips), steals timing from the real word, and throws the caret. A bare "["
  // (not a complete [..] pair) also guards half-typed names during a pause.
  function isSpeakerText(span) {
    return span.textContent.indexOf('[') !== -1 || span.textContent.indexOf(']') !== -1;
  }

  // True when nothing but whitespace text sits between nodes a and b.
  function onlyWhitespaceBetween(a, b) {
    let n = a.nextSibling;
    while (n && n !== b) {
      if (n.nodeType === Node.ELEMENT_NODE) return false;
      if (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim() !== '') return false;
      n = n.nextSibling;
    }
    return n === b;
  }

  // Repair a letter that LEAKED across a word boundary (#394): retyping a word's
  // first letter appends it after the PREVIOUS span's trailing space ("Lite " +
  // "Editor " -> "Lite E" + "ditor "). Signature: internal space + no trailing
  // space. Move the post-space fragment to the front of the next word span,
  // reconstituting the word with each span's ORIGINAL data-m/data-d intact.
  function reflowLeakedFragments(root) {
    let changed = false;
    const spans = Array.from(root.querySelectorAll('span[data-m]'));
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (!span.isConnected || span.classList.contains('speaker')) continue;
      if (isSpeakerText(span)) continue;
      const txt = span.textContent;
      if (!/\S\s+\S/.test(txt) || /\s$/.test(txt)) continue;
      const next = span.nextElementSibling;
      if (!next || !next.hasAttribute('data-m') || next.classList.contains('speaker')) continue;
      if (isSpeakerText(next)) continue;
      if (!onlyWhitespaceBetween(span, next)) continue;
      const cut = txt.lastIndexOf(' ');
      span.textContent = txt.slice(0, cut).replace(/\s+$/, '') + ' ';
      next.textContent = txt.slice(cut + 1) + next.textContent;
      changed = true;
    }
    return changed;
  }

  // Merge spans JOINED by deleting the space between two words — the inverse of
  // splitWordSpan (#394): a span with no trailing space, followed by a word
  // span, is glued back into one (start of first, end of last); chains for 3+.
  function mergeJoinedSpans(root) {
    let changed = false;
    const spans = Array.from(root.querySelectorAll('span[data-m]'));
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (!span.isConnected || span.classList.contains('speaker')) continue;
      if (isSpeakerText(span)) continue;
      while (span.textContent.length > 0 && !/\s$/.test(span.textContent)) {
        const next = span.nextElementSibling;
        if (!next || !next.hasAttribute('data-m') || next.classList.contains('speaker')) break;
        if (isSpeakerText(next)) break;
        if (!onlyWhitespaceBetween(span, next)) break;
        const m = parseInt(span.getAttribute('data-m'), 10) || 0;
        const nm = parseInt(next.getAttribute('data-m'), 10) || 0;
        const nd = parseInt(next.getAttribute('data-d'), 10) || 0;
        span.setAttribute('data-d', String(Math.max(0, (nm + nd) - m)));
        span.textContent = span.textContent + next.textContent;
        next.remove();
        changed = true;
      }
    }
    return changed;
  }

  // Run the span repairs on `root` and, if the set of word spans changed
  // (split added / merge removed), rebuild the player's word index so the new
  // spans highlight and removed ones don't linger. Reflow only moves text
  // between existing nodes, so it never changes the count. Called from both the
  // blur handler and the debounced sanitise pass.
  function normalizeTranscriptSpans(root) {
    if (!root || imeComposing) return;
    // The caret is measured BEFORE anything in this pass mutates text (#511).
    // The nbsp walk used to run first, and writing nodeValue on the text node
    // holding the caret collapses the selection to a node boundary —
    // saveCaretOffset then recorded that corpse and the restore faithfully
    // reproduced it, parking the caret before the word being typed after
    // every natural typing pause. Both pre-steps below preserve total
    // character count (nbsp→space is same-length; the artifact unwrap MOVES
    // text nodes rather than rewriting them), so offsets measured here stay
    // valid for the restore. Only when the transcript has focus — on blur
    // there is nothing to preserve.
    // root may be a single <p> on the paragraph-local pass (#517 perf), but
    // focus always sits on the contenteditable HOST — comparing against root
    // made hasFocus permanently false on the scoped path, which silently
    // disabled this whole guard and resurrected #511 (mutations ran, caret
    // never saved, never restored). saveCaretOffset's own containment check
    // still returns null when the caret is outside THIS scope, so a pass over
    // a paragraph the caret isn't in stays a no-op for selection.
    const host = root.matches && root.matches('p')
      ? (root.closest('#hypertranscript') || root) : root;
    const hasFocus = document.activeElement === host;
    const caret = hasFocus ? saveCaretOffset(root) : null;
    // nbsp -> normal space (#339); flagged, because rewriting the caret's own
    // node is precisely the mutation that needs the restore afterwards
    let nbspRewritten = false;
    if (root.textContent.indexOf(' ') !== -1) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.indexOf(' ') !== -1) {
          node.nodeValue = node.nodeValue.replace(/ /g, ' ');
          nbspRewritten = true;
        }
      }
    }
    // artifact hygiene runs regardless of the timing-repair switch (#415)
    const unwrapped = scrubEditingArtifacts(root);
    const preChanged = nbspRewritten || unwrapped;
    if (!WORD_SPLIT_TIMING) {
      // no timing repairs, but the pre-steps may still have broken the live
      // selection — restore before leaving (#511)
      if (caret !== null && preChanged) restoreCaretOffset(root, caret);
      return;
    }
    // disjoint conditions, in order: reflow (internal space + no trailing),
    // merge (no internal + no trailing), split (internal space + trailing).
    const reflowed = reflowLeakedFragments(root);
    let merged = mergeJoinedSpans(root);
    let split = false;
    const spans = root.querySelectorAll('span[data-m]');
    for (let i = 0; i < spans.length; i++) {
      if (!isSpeakerText(spans[i]) && /\S\s+\S/.test(spans[i].textContent)) {
        splitWordSpan(spans[i]);
        split = true;
      }
    }
    if (caret !== null && (preChanged || reflowed || merged || split)) {
      restoreCaretOffset(root, caret);
    }
    // Re-index whenever merge or split FIRED — not on a span-count comparison:
    // a merge (−1) plus a split (+1) in the same pass nets zero yet leaves
    // wordArr holding removed nodes and missing new ones. Reflow keeps the
    // span elements themselves, so it needs no re-index.
    const inst = window.hyperaudioInstance;
    if (inst && typeof inst.setupTranscriptWords === 'function'
        && (merged || split)) {
      inst.setupTranscriptWords();
      if (typeof inst.updateTranscriptVisualState === 'function') {
        const player = document.querySelector('#hyperplayer');
        const t = player && !isNaN(player.currentTime) ? player.currentTime : (inst.currentTime || 0);
        inst.updateTranscriptVisualState(t, true);
      }
    }
  }

  // Speaker names follow the Speakers toggle (#883). Called by the toggle, on
  // every transcript (re)load through hyperaudio() below, and after undo and
  // redo, so a transcript drawn while Speakers is off has its names hidden.
  // Showing clears only the display: the style also holds a strike.
  function applySpeakersVisibility(root) {
    const toggle = document.querySelector('#show-speakers');
    const scope = root || document.querySelector('#hypertranscript');
    if (toggle === null || scope === null) return;
    scope.querySelectorAll('.speaker').forEach((speaker) => {
      if (toggle.checked === true) {
        speaker.style.display = '';
        if (speaker.getAttribute('style') === '') speaker.removeAttribute('style');
      } else {
        speaker.style.display = 'none';
      }
    });
  }
  window.hyperaudioApplySpeakersVisibility = applySpeakersVisibility;

  function hyperaudio() {
    applySpeakersVisibility();
    // Leave a small gap below the navbar when autoscrolling the active paragraph
    // (passed natively as scrollOffset to the 2.5.x options-object constructor).
    // Clears the corner buttons' band (#480) while staying under the
    // inter-line gap: at 36 the previous line's bottom few pixels peeked into
    // the viewport top as a sliced sliver when autoscroll parked a paragraph.
    const SCROLL_TOP_GAP = 30;

    // hyperaudio() runs on every transcript (re)load — tear down the previous
    // instance so its player/document listeners don't accumulate (2.6.0 API).
    if (window.hyperaudioInstance && typeof window.hyperaudioInstance.destroy === 'function') {
      window.hyperaudioInstance.destroy();
    }

    const hyperaudioInstance = new HyperaudioLite({
      transcript: "hypertranscript",
      player: "hyperplayer",
      minimizedMode: false,
      autoScroll: true,
      doubleClick: true,
      webMonetization: false,
      // The user's choice (#615, settings.js): a double-click always moves
      // the playhead; whether it also plays is a matter of taste. Read here
      // so every re-init honours it; the toggle also sets it live.
      playOnClick: window.HyperaudioSettings ? window.HyperaudioSettings.get('playOnDoubleClick') : false,
      scrollOffset: SCROLL_TOP_GAP,
      // The element that actually scrolls is .transcript-holder, not
      // #hypertranscript (the library default, which is absolutely positioned
      // and doesn't scroll here). Official option since 2.6.0 (#254).
      scrollContainer: document.querySelector('.transcript-holder'),
    });

    // Patch for #294: if the library's polling chain runs while wordArr
    // still references a span deleted by an in-progress edit, the original
    // can throw on a detached word's parentNode and the chain dies silently.
    // Strip detached entries before delegating — the next debounced
    // refreshHyperaudioInstance will rebuild wordArr from the live DOM.
    // (Kept under 2.6.0: the delta-update rewrite is more defensive but some
    // paths still walk parentNode on words an in-progress edit may detach.)
    const originalUpdateVisualState = hyperaudioInstance.updateTranscriptVisualState.bind(hyperaudioInstance);
    hyperaudioInstance.updateTranscriptVisualState = function (...args) {
      if (hyperaudioInstance.wordArr) {
        const live = hyperaudioInstance.wordArr.filter(w => w.n && w.n.parentNode);
        if (live.length !== hyperaudioInstance.wordArr.length) {
          hyperaudioInstance.wordArr = live;
        }
      }
      // forward all args (e.g. the second "force" flag the library passes on seek)
      return originalUpdateVisualState(...args);
    };

    window.hyperaudioInstance = hyperaudioInstance;

    // (The top-gap scrollToParagraph override is gone — 2.5.x applies it natively
    // via the scrollOffset option passed to the constructor above.)

    // Pause autoscroll while the user is actively typing so it doesn't yank the
    // view mid-edit; resume shortly after. Uses 'input' (content changes) so
    // clicking a word to seek still autoscrolls. Attach once per transcript
    // ELEMENT, remembered by identity (#675): the caption editor clones the
    // transcript into its cache and puts the clone back on return, and a
    // clone carries attributes but not listeners — so a data- attribute as
    // the guard said "already attached" of an element that had nothing
    // attached, and from then on typing marked no maintenance dirty: a typed
    // [speaker] label stayed plain text until the next project switch.
    const transcriptEl = document.querySelector('#hypertranscript');
    if (transcriptEl !== null && !transcriptInputWired.has(transcriptEl)) {
      transcriptInputWired.add(transcriptEl);
      let typingResume = null;
      transcriptEl.addEventListener('input', (event) => {
        const hla = window.hyperaudioInstance;
        if (hla && typeof hla.pauseAutoscroll === 'function') {
          hla.pauseAutoscroll();
        }
        if (typeof window.hyperaudioRequestTranscriptMaintenance === 'function') {
          window.hyperaudioRequestTranscriptMaintenance(event, 'sanitise');
        } else if (window.transcriptMaintenance) {
          window.transcriptMaintenance.markDirty('sanitise');
        }
        clearTimeout(typingResume);
        typingResume = setTimeout(() => {
          const inst = window.hyperaudioInstance;
          if (inst && typeof inst.resumeAutoscroll === 'function') {
            inst.resumeAutoscroll();
          }
        }, 1500);
      });

      // Word-span normalization (split/merge/reflow + re-index) runs on blur,
      // and the debounced sanitise pass runs it too so it also fires while
      // editing without a blur (e.g. clicking words to seek). See normalize-
      // TranscriptSpans above and the sanitise() call below.
      transcriptEl.addEventListener('blur', () => {
        if (typeof window.hyperaudioFlushTranscriptMaintenance === 'function'
            && window.hyperaudioFlushTranscriptMaintenance('sanitise-blur', {
              force: true,
              global: true,
            })) return;
        mutateTranscript(
          () => normalizeTranscriptSpans(transcriptEl),
          'normalize-blur',
          'normalization',
        );
      });
    }

    const sanitisationCheck = function () {
      let rootnode = document.querySelector("#hypertranscript");
      let sourceMedia = document.querySelector("#hyperplayer").src;
      let track = document.querySelector('#hyperplayer-vtt');

      // Conservative preflight for the exact transcript mutations performed
      // below. A clean paragraph still crosses the gateway (for audit/view
      // classification), but can explicitly skip history's two whole-document
      // snapshots. Any uncertain or repairable shape keeps normal history.
      function scopeNeedsSanitise(scope) {
        if (!scope || scope.textContent.indexOf(' ') !== -1) return true;
        if (scope.querySelector('span:not([data-m]):not(.speaker)')) return true;
        if (Array.from(scope.querySelectorAll('span[style]'))
          .some((span) => hasUnsupportedTranscriptStyle(span))) return true;

        const spans = scope.querySelectorAll('span[data-m]');
        for (let i = 0; i < spans.length; i += 1) {
          const span = spans[i];
          const text = span.textContent;
          if (!span.classList.contains('speaker') && !isSpeakerText(span)) {
            if (/\S\s+\S/.test(text)) return true;
            if (text.length > 0 && !/\s$/.test(text)) {
              const next = span.nextElementSibling;
              if (next && next.hasAttribute('data-m')
                  && !next.classList.contains('speaker') && !isSpeakerText(next)
                  && onlyWhitespaceBetween(span, next)) return true;
            }
          }
          if (text.includes('[') && text.includes(']')
              && (!text.trim().startsWith('[') || !text.trim().endsWith(']'))
              && / *\[[^\]]*]/.test(text)) return true;
        }

        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement.tagName === 'SPAN'
              || node.textContent.replaceAll('\n', '').trim().length === 0) continue;
          if ((node.previousSibling && node.previousSibling.tagName === 'SPAN')
              || node.nextSibling !== null) return true;
        }
        return false;
      }

      function sanitise(options) {
        const opts = options || {};
        let d = new Date();
        let starttime = d.getTime();

        // the container only holds a transcript when there are timed spans –
        // during transcription it holds loader or error markup whose text
        // nodes have no span siblings, and walking those used to throw
        if (rootnode.querySelector("span[data-m]") === null) {
          return;
        }

        const requestedScopes = Array.isArray(opts.scopes) ? opts.scopes : [];
        const localScopes = requestedScopes.filter((scope) => scope && scope.isConnected
          && rootnode.contains(scope) && scope.matches('p'));
        const roots = localScopes.length === requestedScopes.length && localScopes.length > 0
          ? localScopes : [rootnode];
        const refreshDerived = opts.refreshDerived !== false || roots[0] === rootnode;

        // Repair split/merged/reflowed word spans on the debounced pass too, not
        // just on blur — editing while clicking words to seek never fires a blur,
        // so this keeps the spans and the player's word index correct mid-edit
        // (#394). Self-contained: it re-indexes when the span set changes.
        roots.forEach((scope) => normalizeTranscriptSpans(scope));

        // check that transcript has the focus

        // check for focus
        let isTranscriptFocused = false;
        let isCaptionEditorFocused = false;


        if (document.activeElement === rootnode) {
          isTranscriptFocused = true;
        }


        roots.forEach((scope) => {
          let walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null, false);

          while (walker.nextNode()) {

          if (walker.currentNode.textContent.replaceAll('\n', '').trim().length > 0
              && walker.currentNode.parentElement.tagName !== "SPAN") {

            // if previousSibling is a span, add the textContent of currentNode to it
            if (walker.currentNode.previousSibling !== null && walker.currentNode.previousSibling.tagName === "SPAN") {
              walker.currentNode.previousSibling.textContent += walker.currentNode.textContent;
            } else if (walker.currentNode.nextSibling !== null) {
              // assume nextSibling is a span for now and add textContent of currentNode to that
              walker.currentNode.nextSibling.textContent += walker.currentNode.textContent;
            } else {
              // orphan text node with no siblings at all – leave it alone
              continue;
            }

            // remove currentNode as we've merged its contents
            //walker.currentNode.parentNode.removeChild(walker.currentNode);
            walker.currentNode.textContent = "";
          }
          }
        });

        // look for speakers and break them out into their own spans

        let speakerChanged = false;
        roots.forEach((scope) => {
          const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null, false);

          while (walker.nextNode()) {
          if (walker.currentNode.textContent.replaceAll('\n', '').replaceAll('  ', ' ').trim().length > 0
              && walker.currentNode.parentElement.tagName === "SPAN" && walker.currentNode.textContent.includes('[') && walker.currentNode.textContent.includes(']')) {

            // if previousSibling is a span, add the textContent of currentNode to it
            if (walker.currentNode.textContent.trim().startsWith('[') === false || walker.currentNode.textContent.trim().endsWith(']') === false) {
             

              //look for text in square brackets — extract one label per pass;
              //any further bracketed labels stay in the text for the next pass
              //(match() returns an array: coercing it to a string corrupted
              //"[A] words [B]" into a single "[A], [B]" label)
              const regex = / *\[[^\]]*]/;
              const found = walker.currentNode.textContent.match(regex);

              // includes('[') + includes(']') admits reversed brackets
              // ("]foo[") with no complete [..] pair — nothing to extract
              if (found === null) { continue; }

              let startsWithSpeaker = false;
              if (walker.currentNode.textContent.trim().startsWith('[') === true){
                startsWithSpeaker = true;
              }

              // The span is a label already and the text starts with it
              // (#792): a word retyped after a speaker label. Deleting the
              // word took the label's trailing space with it and left the
              // caret at the label's end, so the typed word went INTO the
              // label span. Splitting it out below kept the parent's class
              // and timing, so the word became a second label: bold, untimed,
              // hidden with Speakers off. Instead the label stays where it
              // is, with its space back, and the typed text moves into the
              // next word span: in the reported case the emptied original,
              // still holding its timing. A span that holds a word already
              // takes it too, and the split pass divides them.
              const labelSpan = walker.currentNode.parentNode;
              if (startsWithSpeaker === true && labelSpan.classList.contains('speaker')) {
                const typed = walker.currentNode.textContent.replace(regex, '').trim();
                walker.currentNode.textContent = found[0].trim() + ' ';
                if (typed === '') { continue; }
                let next = labelSpan.nextElementSibling;
                if (!next || !next.hasAttribute('data-m') || next.classList.contains('speaker')) {
                  next = document.createElement('span');
                  next.setAttribute('data-m', labelSpan.getAttribute('data-m'));
                  next.setAttribute('data-d', '0');
                  labelSpan.after(next);
                }
                next.textContent = typed + ' ' + next.textContent.trimStart();
                speakerChanged = true;
                if (isTranscriptFocused === true) {
                  // typing carries on after the moved text
                  const range = document.createRange();
                  range.setStart(next.firstChild, typed.length);
                  range.collapse(true);
                  const sel = window.getSelection();
                  sel.removeAllRanges();
                  sel.addRange(range);
                }
                continue;
              }

              walker.currentNode.textContent = walker.currentNode.textContent.replace(regex, '');

              let span = document.createElement("span");
              span.textContent = found[0] + ' ';

              if (span.textContent.includes('[') && span.textContent.includes(']')) {
                span.classList.add("speaker");
                closedSpeaker = false;
                speakerChanged = true;
              }

              // add the classes of the current node
              span.classList.add(...walker.currentNode.parentNode.classList);
              //DOMTokenList.prototype.add.apply(span.classList, walker.currentNode.parentNode.classList);

              span.setAttribute("data-d","0");

              if (startsWithSpeaker === true) {
                span.setAttribute("data-m",walker.currentNode.parentNode.getAttribute("data-m"));
                walker.currentNode.parentNode.before(span);
              } else {
                // The label is timed to the speech it introduces: the next
                // word. At the end of a paragraph that word is in the next
                // paragraph, and at the end of the transcript there is none,
                // so the label takes the end of the word it was typed after
                // (#418). Without this the label was removed and then lost.
                const parentSpan = walker.currentNode.parentNode;
                let nextEl = parentSpan.nextElementSibling;
                if (!nextEl || !nextEl.hasAttribute("data-m")) {
                  const allSpans = Array.from(rootnode.querySelectorAll("span[data-m]"));
                  nextEl = allSpans[allSpans.indexOf(parentSpan) + 1] || null;
                }
                const nextStart = nextEl
                  ? nextEl.getAttribute("data-m")
                  : String((parseInt(parentSpan.getAttribute("data-m"), 10) || 0)
                    + (parseInt(parentSpan.getAttribute("data-d"), 10) || 0));
                span.setAttribute("data-m",nextStart);
                let newSpan = document.createElement("span");
                newSpan.setAttribute("data-m",nextStart);

                newSpan.innerHTML = "&nbsp;";
                walker.currentNode.parentNode.after(span);
                span.after(newSpan);

                // set the cursor
                const range = document.createRange();
                const sel = window.getSelection();
                // just before the next word, so a word typed next stays its
                // own word; at the end of a paragraph there is none (#418)
                if (newSpan.nextElementSibling) range.setStartBefore(newSpan.nextElementSibling);
                else range.setStartAfter(newSpan);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
              }
            }
          }
          }
        });

        // The fast pass deliberately stops before transcript-wide derived
        // products. They are refreshed by the settle queue or synchronously at
        // an observation barrier (blur/history/export). Speaker extraction is
        // the rare local operation that changes the word-node set, so keep the
        // player index live even before reconciliation.
        if (!refreshDerived) {
          if (speakerChanged && hyperaudioInstance
              && typeof hyperaudioInstance.setupTranscriptWords === 'function') {
            hyperaudioInstance.setupTranscriptWords();
          }
          return;
        }

        // Canonical serialization (transcript-serializer.js): one span per
        // line, two-space indents, data-m before data-d, runtime noise
        // dropped. Replaces the old raw-innerHTML + strip-all-classes regex —
        // which also (wrongly) removed the semantic speaker class.
        // The HTML download link is built when it is clicked (#734), not on
        // every settle: serialising a long transcript into a data: URL was a
        // whole-transcript pass for a link seldom used.
        const serialized = () => (typeof serializeTranscriptHtml === 'function'
          ? serializeTranscriptHtml(rootnode)
          : rootnode.innerHTML.replace(/ class=".*?"/g, ''));
        downloadHtmlStale = true;

        if ((isTranscriptFocused === true || captionsBehindTranscript === true)
            && updateCaptionsFromTranscript === true) {
          const hypertranscript = serialized();
          const words = document.querySelectorAll("[data-m]");
          hyperaudioInstance.wordArr = hyperaudioInstance.createWordArray(words);
          hyperaudioInstance.parentElements = hyperaudioInstance.transcript.getElementsByTagName(hyperaudioInstance.parentTag);

          if (hyperaudioInstance.currentTime !== undefined) {
            hyperaudioInstance.updateTranscriptVisualState(hyperaudioInstance.currentTime);
          }

          /*let hypertranscript = rootnode.innerHTML.replace(/ class=".*?"/g, '');
          document.querySelector('#download-html').setAttribute('href', 'data:text/html,'+encodeURIComponent(hypertranscript));*/

          // Once. This used to call generateCaptionsFromTranscript and then
          // repeat caption().init directly, discarding the result — the whole
          // generation run twice per settle, which on a long transcript was
          // the larger half of the cost. The repeat was not harmless either:
          // init forces the caption track to 'showing', undoing the
          // mp3/m4a case that generateCaptionsFromTranscript had just hidden.
          generateCaptionsFromTranscript(hypertranscript, sourceMedia, track);
        }

        if (isCaptionEditorFocused === true && updateCaptionsFromTranscript === false) {
          generateCaptionsFromCaptionEditor();
        }

        d = new Date();
        //console.log("sanitising took "+(d.getTime() - starttime)+"ms");
      }

      function runSanitise(options, origin) {
        const opts = options || {};
        const requested = Array.isArray(opts.scopes) ? opts.scopes : [];
        const validLocal = requested.filter((scope) => scope && scope.isConnected
          && rootnode.contains(scope) && scope.matches('p'));
        const scopes = validLocal.length === requested.length && validLocal.length > 0
          ? validLocal : [rootnode];
        const captureHistory = scopes.some((scope) => scopeNeedsSanitise(scope));
        // a local pass names its paragraphs, so history can look at those
        // alone rather than the whole transcript (#734)
        return mutateTranscript(
          () => sanitise(opts),
          origin || 'sanitise',
          'normalization',
          captureHistory,
          scopes[0] === rootnode ? null : scopes,
        );
      }

      // Fast maintenance is paragraph-local; a second, longer idle window owns
      // the global derived work (canonical download + captions). Mutation
      // records identify the paragraph touched by contenteditable without
      // trusting InputEvent.target, which is normally the transcript host.
      if (window.transcriptMaintenance) window.transcriptMaintenance.destroy();
      if (window.transcriptReconciliation) window.transcriptReconciliation.destroy();
      if (window.transcriptMaintenanceObserver) window.transcriptMaintenanceObserver.disconnect();

      const dirtyScopes = new Set();
      let pendingGlobal = true;
      let lastMode = 'none';
      let lastScopeCount = 0;

      const paragraphOf = (node) => {
        const element = node && node.nodeType === Node.ELEMENT_NODE
          ? node : node && node.parentElement;
        const paragraph = element && element.closest ? element.closest('p') : null;
        return paragraph && rootnode.contains(paragraph) ? paragraph : null;
      };

      // Native editing may deliver MutationObserver callbacks before its
      // subsequent input event. Keep those records instead of letting an empty
      // callback discard them; input remains the signal that queues work.
      let deliveredRecords = [];
      const observer = new MutationObserver((records) => {
        deliveredRecords.push(...records);
      });
      observer.observe(rootnode, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      window.transcriptMaintenanceObserver = observer;

      const captureDirtyScopes = (hint) => {
        const records = deliveredRecords.concat(observer.takeRecords());
        deliveredRecords = [];
        if (records.length > 0) {
          records.forEach((record) => {
            const paragraph = paragraphOf(record.target);
            if (paragraph) dirtyScopes.add(paragraph);
            else pendingGlobal = true;
          });
          return;
        }
        const direct = hint && hint.target ? null : paragraphOf(hint);
        if (direct) dirtyScopes.add(direct);
        else pendingGlobal = true;
      };

      let reconciliation;
      const maintenance = window.createTranscriptMaintenanceQueue({
        delay: 1000,
        canRun: () => captionMode !== true && imeComposing !== true,
        run: (origin) => {
          const scopes = Array.from(dirtyScopes);
          const scopesAreLocal = scopes.length > 0 && scopes.every((scope) => scope
            && scope.isConnected && rootnode.contains(scope) && scope.matches('p'));
          const global = pendingGlobal || !scopesAreLocal
            || /(?:blur|history|global|initial)/.test(origin || '');
          runSanitise(
            { scopes: global ? null : scopes, refreshDerived: global },
            global ? (origin || 'sanitise') : 'sanitise-local',
          );
          observer.takeRecords(); // mutations made by maintenance are not user edits
          deliveredRecords = [];
          pendingGlobal = false;
          dirtyScopes.clear();
          lastMode = global ? 'global' : 'local';
          lastScopeCount = global ? 0 : scopes.length;
          if (global && reconciliation) reconciliation.cancel();
        },
      });
      // The settle pass costs in proportion to the whole transcript, so on a
      // long one it waits for a longer pause in typing (#734): 3 s up to
      // 20k words, then a further second per 10k words, up to 10 s.
      const settleDelay = () => {
        const words = rootnode.getElementsByTagName('span').length;
        return Math.min(10000, 3000 + Math.max(0, Math.round((words - 20000) / 10000)) * 1000);
      };
      reconciliation = window.createTranscriptMaintenanceQueue({
        delay: settleDelay,
        canRun: () => captionMode !== true && imeComposing !== true,
        run: (origin) => {
          maintenance.cancel();
          runSanitise({ refreshDerived: true }, origin || 'sanitise-settle');
          observer.takeRecords();
          deliveredRecords = [];
          pendingGlobal = false;
          dirtyScopes.clear();
          lastMode = 'global';
          lastScopeCount = 0;
        },
      });
      window.transcriptMaintenance = maintenance;
      window.transcriptReconciliation = reconciliation;

      window.hyperaudioRequestTranscriptMaintenance = function (hint, reason, options) {
        captureDirtyScopes(hint);
        const queued = maintenance.markDirty(reason || 'sanitise');
        if (!(options && options.reconcile === false)) {
          reconciliation.markDirty('sanitise-settle');
        }
        return queued;
      };

      window.hyperaudioFlushTranscriptMaintenance = function (origin, options) {
        if (options && options.global) pendingGlobal = true;
        return maintenance.flush(origin || 'sanitise', {
          force: !!(options && options.force),
        });
      };

      window.hyperaudioInspectTranscriptMaintenance = function () {
        return {
          local: maintenance.inspect(),
          reconciliation: reconciliation.inspect(),
          pendingGlobal,
          dirtyScopes: dirtyScopes.size,
          lastMode,
          lastScopeCount,
        };
      };

      // Downloads are named after the project (#637). The four oldest links
      // carry a fixed name in the markup, so every project's captions arrived
      // as hyperaudio.vtt while everything newer — the document exports, the
      // media export and its sidecars, the .hyperaudio itself — already used
      // the title. Same rule as those, through the shared safeExportName, with
      // the markup's own name as the fallback for an untitled project.
      const DOWNLOAD_SUFFIX = {
        'download-vtt': '.vtt',
        'download-vtt-words': '.words.vtt',
        'download-srt': '.srt',
        'download-html': '.html',
      };
      // The markup's own name is kept on each link the FIRST time through, so
      // an untitled project gets it back. This block runs again on every
      // hyperaudioInit, by which time the links carry the previous project's
      // title; reading the attribute here recorded that as the default, and
      // a return on '' left it there. Same once-only guard for the listeners.
      Object.keys(DOWNLOAD_SUFFIX).forEach((id) => {
        const link = document.getElementById(id);
        if (link !== null && !link.dataset.markupName) {
          link.dataset.markupName = link.getAttribute('download') || ('hyperaudio' + DOWNLOAD_SUFFIX[id]);
        }
      });
      const nameDownloadLinks = () => {
        const save = window.HyperaudioSave;
        const title = save && typeof save.getProjectTitle === 'function' ? save.getProjectTitle() : '';
        const base = typeof window.safeExportName === 'function' ? window.safeExportName(title, '') : '';
        Object.keys(DOWNLOAD_SUFFIX).forEach((id) => {
          const link = document.getElementById(id);
          if (link !== null) link.setAttribute('download', base === '' ? link.dataset.markupName : base + DOWNLOAD_SUFFIX[id]);
        });
      };
      // on the way out, and whenever the library moves, so a rename lands
      if (!document.body.dataset.downloadNamesWired) {
        document.body.dataset.downloadNamesWired = '1';
        Object.keys(DOWNLOAD_SUFFIX).forEach((id) => {
          const link = document.getElementById(id);
          if (link !== null) link.addEventListener('click', nameDownloadLinks);
        });
        document.addEventListener('hyperaudioLibraryChanged', nameDownloadLinks);
      }
      nameDownloadLinks();

      // Both caption links took their address from the two caption WRITERS
      // alone, which run on transcription, caption-editor entry, regenerate
      // and sanitise. None of them runs at boot — the boot pass builds the
      // TRACK straight from the generator — and the project-restore and
      // VTT-import routes wrote at most the WebVTT link. So a fresh page
      // handed you an empty .vtt and .srt, and a reloaded project an empty
      // .srt, with no sign anything was wrong. The captions themselves were
      // never missing: the live track has had them all along.
      //
      // One helper writes both, from whatever VTT its caller holds. The SRT
      // is the same cues in the other format, which media-export already
      // knows how to write, so there is no second serialiser here.
      const setCaptionDownloadLinks = (vtt) => {
        if (typeof vtt !== 'string' || vtt.trim() === '') return false;
        const vttLink = document.getElementById('download-vtt');
        if (vttLink !== null) {
          vttLink.setAttribute('href', 'data:text/vtt,' + encodeURIComponent(vtt));
        }
        const srtLink = document.getElementById('download-srt');
        const captions = window.MediaExportCaptions;
        if (srtLink !== null && captions !== undefined) {
          const srt = captions.cuesToSrt(captions.parseVttCues(vtt)).replace(/^\n/, '');
          if (srt.trim() !== '') {
            srtLink.setAttribute('href', 'data:text/srt,' + encodeURIComponent(srt));
          }
        }
        return true;
      };
      window.setCaptionDownloadLinks = setCaptionDownloadLinks;

      // The backstop, for any route that leaves a link empty: on the way out,
      // fill from the live track, which is the captions whatever produced
      // them. Capture phase, so anything reading the address later in the
      // same click — the speaker colouring (#536) — sees the real file.
      const fillEmptyCaptionLinks = () => {
        const empty = (id) => {
          const link = document.getElementById(id);
          return link !== null && (link.getAttribute('href') || '').length === 0;
        };
        if (!empty('download-vtt') && !empty('download-srt')) return;
        const save = window.HyperaudioSave;
        setCaptionDownloadLinks(save && typeof save.getCaptionsVtt === 'function'
          ? save.getCaptionsVtt() : '');
      };
      ['download-vtt', 'download-srt'].forEach((id) => {
        const link = document.getElementById(id);
        if (link !== null) link.addEventListener('click', fillEmptyCaptionLinks, true);
      });

      ['download-html', 'download-vtt', 'download-srt', 'download-vtt-words',
        'download-hypertranscript'].forEach((id) => {
        const link = document.getElementById(id);
        if (!link || link.dataset.maintenanceBarrier === '1') return;
        link.dataset.maintenanceBarrier = '1';
        link.addEventListener('click', () => {
          const state = window.hyperaudioInspectTranscriptMaintenance();
          if (!state.pendingGlobal && !state.local.dirty
              && !state.reconciliation.dirty) return;
          window.hyperaudioFlushTranscriptMaintenance('sanitise-export', {
            force: true,
            global: true,
          });
        }, true);
      });

      // Preserve the original first canonicalisation. Afterwards, unrelated
      // key/touch activity cannot create work: it can only postpone work that
      // a transcript input (or an explicit producer) already marked dirty.
      maintenance.markDirty('sanitise-initial');
      window.onload = () => {
        pendingGlobal = true;
        maintenance.markDirty('sanitise-initial');
      };
      document.onkeyup = () => {
        maintenance.schedule('sanitise');
        reconciliation.schedule('sanitise-settle');
      };
      document.ontouchend = () => {
        maintenance.schedule('sanitise');
        reconciliation.schedule('sanitise-settle');
      };

      // History restore replaces the transcript DOM synchronously. Cancel any
      // timer belonging to the pre-restore DOM and run exactly one fresh pass;
      // its explicit fold policy lets history amend the restored entry without
      // consuming redo or creating a visible step.
      window.hyperaudioNormalizeAfterHistoryRestore = function () {
        pendingGlobal = true;
        const flushed = maintenance.flush('history-restore-normalize', { force: true });
        // an undone or redone strikeout changes the words the captions say
        window.hyperaudioRefreshCaptionsFromTranscript();
        return flushed;
      };

      //longpress to set playhead on mobile

      function longPress(element, callback) {
        let pressTimer;
        element.addEventListener("touchstart", function(e) {
          pressTimer = setTimeout(function() {
            callback(e);
          }, 2000);
        });
        element.addEventListener("touchend", function(e) {
          clearTimeout(pressTimer);
        });
      }

      longPress(rootnode, function(e) {
        const startTime = e.target.getAttribute('data-m');
        if (startTime !== null) {
          e.target.classList.add("active");
          hyperaudioInstance.myPlayer.setTime(startTime/1000);
          hyperaudioInstance.setPlayHead(e);
          hyperaudioInstance.checkPlayHead();
        }
      });

    };

    sanitisationCheck();

    let showSpeakers = document.querySelector('#show-speakers');

    showSpeakers.addEventListener('change', function () {
      applySpeakersVisibility();
    });
  }

  // (Removed the old ≤480px hack that cloned #hyperplayer into .transcript-holder
  // and deleted the original — the responsive layout (#349) now keeps the player
  // in its pinned pane, so moving it into the transcript broke both.)

  // The sidebar button, bound once. It was bound inside hyperaudio(), which
  // runs on every transcript load, so each load added a copy with its own
  // idea of whether the sidebar was open, and with the sidebar closed one
  // copy opened it and another closed it again in the same click.
  const videoElement = document.querySelector("#hyperplayer");
  let sidebarOpen = true;

  document.querySelector('#sidebar-toggle').addEventListener('click', (e) => {

    if (sidebarOpen === true) {
      document.querySelector('.holder').style.left = 0;
      document.querySelector('.main-panel').style.left = 0;
      document.querySelector('.transcript-holder').style.left = '16px';
      // slide the side panel off-screen too — otherwise it lingers
      // underneath and the video peeks through the 8px gap above the
      // floating transcript card (#375)
      document.querySelector('.side-panel').style.left = '-400px';
      document.querySelector('#sidebar-close-icon').style.display = "none";
      document.querySelector('#sidebar-open-icon').style.display = "block";
      sidebarOpen = false;
    } else {
      document.querySelector('.holder').style.left = "400px";
      document.querySelector('.main-panel').style.left = "400px";
      document.querySelector('.transcript-holder').style.left = "400px";
      document.querySelector('.side-panel').style.left = '0px';
      document.querySelector('#sidebar-close-icon').style.display = "block";
      document.querySelector('#sidebar-open-icon').style.display = "none";
      sidebarOpen = true;
    }

    document.querySelector('#sidebar-toggle').setAttribute('aria-pressed', String(sidebarOpen));
    // lets the CSS align the navbar's leading edge with the transcript card,
    // whose left gutter differs between the open and collapsed layouts
    document.body.classList.toggle('sidebar-collapsed', sidebarOpen === false);

    if(
      document.pictureInPictureEnabled &&
      !videoElement.disablePictureInPicture) {
      try {
        if (sidebarOpen === false) {
          videoElement.requestPictureInPicture();
        } else {
          document.exitPictureInPicture();
        }
      } catch(err) {
          console.error(err);
      }
    }
  });

  // On small screens the same button opens the Recents drawer instead
  // (responsive.js intercepts the click), so when the layout returns to
  // desktop restore aria-pressed to the desktop sidebar state.
  window.matchMedia('(max-width: 948px)').addEventListener('change', (ev) => {
    if (!ev.matches) {
      document.querySelector('#sidebar-toggle').setAttribute('aria-pressed', String(sidebarOpen));
    }
  });

  hyperaudio();

  function hyperaudioGenerateCaptionsFromTranscript() {
    let sourceMedia = document.querySelector("#hyperplayer").src;

    // Tear down the previous media's caption <track> before regenerating. A fresh
    // transcription reuses the same <video>/<track>; left in 'showing' mode the old
    // track keeps the PREVIOUS media's cue painted, so the new captions render on
    // top of the stale line (the "double captions" of #356/#287). The Recents-load
    // path already resets via resetCaptionTrack (storage.js) — the transcribe /
    // regenerate path must too. Fall back to the existing track if storage.js is
    // absent. (Note: this is the from-scratch entry point; the live-edit sanitise
    // path calls generateCaptionsFromTranscript directly and must NOT reset here,
    // or every keystroke would swap the track and churn the caption paint.)
    let track = (typeof resetCaptionTrack === 'function' && resetCaptionTrack())
      || document.querySelector('#hyperplayer-vtt');

    populateCaptionEditor(generateCaptionsFromTranscript(getTranscriptData(), sourceMedia, track));

    // Swapping the <track> element drops the old cue's DATA, but a PAUSED video
    // won't re-composite its native caption overlay on its own — so the previous
    // cue's PIXELS stay stranded on screen under the new captions (the remaining
    // half of #356/#287). flushCaptionPaint (hyperaudio-save.js) owns that
    // toggle now, so every caption path shares one implementation rather than
    // each route growing its own — the reason this bug kept returning. Inline
    // fallback kept for when that module is absent.
    if (typeof flushCaptionPaint === 'function') {
      flushCaptionPaint();
    } else {
      const player = document.getElementById('hyperplayer');
      const captionTrack = player && player.textTracks[0];
      if (captionTrack && captionTrack.mode === 'showing') {
        captionTrack.mode = 'hidden';
        captionTrack.mode = 'showing';
      }
    }
  }

  // Captions are generated from what will be HEARD: a struck word is cut from
  // the media, so it has no business in a cue (#633). caption.js takes every
  // [data-m] it finds and knows nothing of strikes — and it is vendored, so
  // the filtering happens here instead, by handing it a detached copy of the
  // transcript with the struck spans removed. A copy, because the live
  // transcript must not lose the words: a strike is reversible, and the
  // transcript is what it is reversed in.
  //
  // Each word span carries its own trailing space, so dropping a span closes
  // the gap behind it with nothing left over.
  function captionSourceWithoutStruckWords() {
    const live = document.querySelector('#hypertranscript');
    const source = captionMode === true ? transcriptCache : live;
    if (source === null || source === undefined) return null;
    // caption.js parses parent.innerHTML and looks for #hypertranscript in
    // it, so the copy has to carry that element, not just its contents.
    // cloneNode rather than an innerHTML round trip: caption.js serialises and
    // parses this host itself, and paying for a second parse here doubled the
    // copy's cost on a long transcript.
    let host;
    if (source === live) {
      host = document.createElement('div');
      host.appendChild(live.cloneNode(true));
    } else {
      host = source.cloneNode(true);   // the cached holder already contains it
    }
    host.querySelectorAll('[data-m][style*="line-through"]').forEach((span) => span.remove());
    return host;
  }

  // Which speaker each generated caption belongs to (#536). Recorded at
  // generation rather than looked up when the file is downloaded: captions
  // diverge from the transcript on the first edit, and from then on the
  // transcript is irrelevant until Regenerate — so a later transcript edit
  // must not silently recolour captions the user had already finished.
  //
  // caption.js reports the speaker of each LINE of a cue (2.3.0, #666): a cue
  // is one speaker's, or — a quick exchange — two speakers', one per line.
  // That report is what is recorded. The boundaries below are the older way,
  // from before caption.js said anything: read off the very transcript copy
  // the cues were built from, by cue start time. They remain for captions
  // that carry no report, and can only ever name one speaker per cue.
  function captionSpeakerBoundaries(host) {
    if (host === null || host === undefined) return [];
    const out = [];
    host.querySelectorAll('span.speaker[data-m]').forEach((span) => {
      const ms = Number(span.getAttribute('data-m'));
      if (!Number.isFinite(ms)) return;
      const text = span.textContent.trim();
      // "[Name]" is the convention everywhere, including the label the
      // sanitiser mints from anything the user types in square brackets;
      // "Name:" is the legacy form older documents carry.
      const bracketed = /^\[([^\]]+)\]/.exec(text);
      const trailing = bracketed === null ? /^([^:]+):$/.exec(text) : null;
      const name = bracketed !== null ? bracketed[1].trim() : (trailing !== null ? trailing[1].trim() : '');
      if (name !== '') out.push({ seconds: ms / 1000, name });
    });
    return out.sort((a, b) => a.seconds - b.seconds);
  }

  // "00:00:01.320" (or an SRT comma) to seconds; NaN for anything else.
  function captionStartSeconds(value) {
    const m = /^(\d+):(\d\d):(\d\d)[.,](\d+)$/.exec(String(value).trim());
    return m === null ? NaN
      : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number('0.' + m[4]);
  }

  // A cue starting exactly on a boundary belongs to the NEW speaker: the label
  // span carries the same data-m as the first word after it, and the cue start
  // is that word's time rounded to milliseconds, so the comparison needs a
  // hair of tolerance to land on the right side.
  // speaker: whose the cue is (its first line). speaker2: the second line's,
  // only where that is somebody else — a dual-speaker caption.
  function speakersFromReport(cap) {
    if (!Array.isArray(cap.speakers) || cap.speakers.every((name) => name === '')) return false;
    const [first, second] = cap.speakers;
    if (typeof first === 'string' && first !== '') cap.speaker = first;
    if (typeof second === 'string' && second !== '' && second !== first) cap.speaker2 = second;
    return true;
  }

  function attachCaptionSpeakers(captions, host) {
    if (Array.isArray(captions) && captions.some((cap) => Array.isArray(cap.speakers))) {
      captions.forEach(speakersFromReport);
      return captions;
    }
    const bounds = captionSpeakerBoundaries(host);
    if (!Array.isArray(captions) || bounds.length === 0) return captions;
    captions.forEach((cap) => {
      const at = captionStartSeconds(cap.start);
      if (!Number.isFinite(at)) return;
      let name = '';
      for (let i = 0; i < bounds.length && bounds[i].seconds <= at + 0.001; i += 1) {
        name = bounds[i].name;
      }
      if (name !== '') cap.speaker = name;
    });
    return captions;
  }

  // When the caption editor has never been built there is nothing recorded and
  // nothing edited, so the transcript is still the whole truth and the speakers
  // for a set of cue times can be read straight off it. ONLY for that case:
  // once captions exist they carry their own speakers, and reading the
  // transcript again is exactly what would let a later transcript edit
  // recolour captions someone had already finished.
  //
  // The cues are generated again, against no player, rather than looked up by
  // start time: nothing has been edited, so the same cues come out, and a cue
  // two speakers share (#666) names them both — which a start time cannot.
  function captionSpeakersForCues(starts) {
    const wanted = Array.isArray(starts) ? starts : [];
    const host = captionSourceWithoutStruckWords();
    let generated = [];
    try {
      const lines = typeof captionLineLengths === 'function' ? captionLineLengths() : { max: 32, min: 21 };
      const rules = typeof captionOptions === 'function' ? captionOptions() : undefined;
      generated = caption().init('hypertranscript', 'caption-speakers-no-player',
        String(lines.max), String(lines.min), null, null, host, rules).data;
    } catch (e) {
      generated = [];
    }
    const byStart = new Map(generated.map((cap) => [String(cap.start), cap]));
    const cues = wanted.map((start) => {
      const match = byStart.get(String(start).replace(',', '.'));
      return match !== undefined ? { start, speakers: match.speakers } : { start };
    });
    if (cues.some((c) => Array.isArray(c.speakers))) cues.forEach(speakersFromReport);
    else attachCaptionSpeakers(cues, host);
    return cues.map(captionSpeakerEntry);
  }
  // One cue's place in the recorded list: a name, or [first, second] where two
  // speakers share it. A plain name stays what it always was, so a project
  // saved before #666 and one saved after read the same way.
  function captionSpeakerEntry(cap) {
    const first = typeof cap.speaker === 'string' ? cap.speaker : '';
    return typeof cap.speaker2 === 'string' && cap.speaker2 !== '' ? [first, cap.speaker2] : first;
  }
  window.captionSpeakersForCues = captionSpeakersForCues;

  // The transcript to READ, wherever it currently lives. In caption mode the
  // element is out of the document — held in the cache while the caption rows
  // have the screen — so anything that reaches for #hypertranscript directly
  // finds nothing. The word-level VTT did, and wrote a bare header. One answer
  // for every reader outside this module, matching the rule
  // captionSourceWithoutStruckWords already follows.
  // A strikeout, or undoing one, changes what is said without an edit in the
  // transcript's text box, so the live-edit pass (which regenerates captions
  // only while the transcript has focus) never saw it. The caption track kept
  // the struck words, and an export with cuts burned them in. Captions follow
  // the transcript unless they have been edited by hand.
  window.hyperaudioRefreshCaptionsFromTranscript = function () {
    if (updateCaptionsFromTranscript !== true) return false;
    const player = document.querySelector('#hyperplayer');
    const track = document.querySelector('#hyperplayer-vtt');
    if (player === null || track === null) return false;
    generateCaptionsFromTranscript(null, player.src, track);
    return true;
  };

  window.currentTranscriptRoot = function currentTranscriptRoot() {
    const live = document.querySelector('#hypertranscript');
    if (captionMode !== true) return live;
    const cached = (transcriptCache === null || transcriptCache === undefined)
      ? null : transcriptCache.querySelector('#hypertranscript');
    return cached !== null ? cached : live;
  };

  function generateCaptionsFromTranscript(hypertranscript, sourceMedia, track) {
    captionsBehindTranscript = false;
    const cap1 = caption();
    // one route for both views: the only difference was which transcript to
    // read, and that is what captionSourceWithoutStruckWords answers
    // how long a generated line may be, from Settings (default 32)
    const lines = typeof captionLineLengths === 'function' ? captionLineLengths() : { max: 32, min: 21 };
    const captionSource = captionSourceWithoutStruckWords();
    // the sentence and paragraph rules (#661, #662), by the project's language
    const rules = typeof captionOptions === 'function' ? captionOptions() : undefined;
    let subs = cap1.init("hypertranscript", "hyperplayer", String(lines.max), String(lines.min), null, null,
      captionSource, rules);

    document.querySelector('#download-vtt').setAttribute('href', 'data:text/vtt,'+encodeURIComponent(subs.vtt));
    document.querySelector('#download-srt').setAttribute('href', 'data:text/srt,'+encodeURIComponent(subs.srt));

    track.kind = "captions";
    //track.label = "English";
    //track.srclang = "en";
    track.src = "data:text/vtt,"+encodeURIComponent(subs.vtt);

    // check to see if it's an mp3 or m4a, in which case we don't display captions
    let extension = document.querySelector('#hyperplayer').src.split('.').pop();
    if (extension === "mp3" || extension === "m4a") {
      document.querySelector('#hyperplayer').textTracks[0].mode = "hidden";
    } else {
      document.querySelector('#hyperplayer').textTracks[0].mode = "showing";
    }
    // Defend this write against a stale caption.js straggler (#515): both the
    // sanitise and regenerate routes funnel through here, and until now they
    // survived only because caption.js defers its own write and registration
    // order happened to put the right one last — safety by accident. The
    // guard (hyperaudio-save.js) re-asserts this src/mode after any straggler
    // when media metadata is still pending; it is a no-op once loaded.
    if (typeof window.guardCurrentCaptionWrite === 'function') {
      window.guardCurrentCaptionWrite();
    }
    return attachCaptionSpeakers(subs.data, captionSource);
  }

  function hasParent(element, parent) {
    let currentElement = element.parentNode;
    
    while (currentElement !== null) {
      if (currentElement === parent) {
        return true;
      }
      
      currentElement = currentElement.parentNode;
    }
    
    return false;
  }
