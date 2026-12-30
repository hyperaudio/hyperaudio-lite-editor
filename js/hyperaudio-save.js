/*
 * ============================================================================
 * .hyperaudio PROJECT SAVE — format, container, OPFS working copy, UI
 * ============================================================================
 *
 * @version 1.3.65 — last changed in release 1.3.65
 *
 * Implements the .hyperaudio format v1.2 (normative spec:
 * docs/hyperaudio-format.md — originated in issue #403). 1.1 added media.kind
 * "link" (remote media embedded when CORS allows, declared URL-only link
 * otherwise, reconciled on open per § 7.3); 1.2 adds media.kind "none",
 * writer-side envelope preservation (§ 8.1), and pins the media.path segment
 * rule, byte-measured caps and STORE-only media (§ 7.1, § 10.2, § 10.3).
 * The format in ten lines — a renamed ZIP; a working SAVE, never an export:
 *   mimetype                   first entry, STORE: "application/vnd.hyperaudio+zip"
 *   hyperaudio.json            source of truth: format version + media descriptor
 *                              + options + texts + provenance + transcript
 *   transcript.html            editor-native copy (compat + sanitized recovery)
 *   transcript.original.json   machine output, immutable, optional
 *   captions.vtt               MAY legitimately diverge from the transcript
 *                              (options.captions.updateFromTranscript: false)
 *   media/<original filename>  byte-for-byte, never re-encoded, STORE entry
 * JSON times in SECONDS (float), DOM in ms; defaults (space:true, struck:false)
 * not serialized; readers ignore unknown entries/fields and reject newer majors;
 * no API keys, no app preferences, no rendered artifacts in the container.
 *
 * Five internal layers; only the BRIDGE touches the editor's DOM:
 *   1. FORMAT     build/validate hyperaudio.json          (pure — node-testable)
 *   2. CONTAINER  zip/unzip via JSZip, whitelist-read     (pure — node-testable)
 *   3. OPFS       the project library (#456): work/<projectId>/ per project
 *                 (saved.json committed by Save, draft.json autosave scratch,
 *                 origin, media), library.json index, per-project Web Locks.
 *                 Save is a SILENT OPFS commit; Export is the only download.
 *   4. BRIDGE     gather() editor state / apply() a loaded project
 *   5. UI         menu items in #file-dropdown, hidden file input, Save button,
 *                 boot restore of the most recently edited project
 *
 * The FORMAT and CONTAINER layers are exported for node --test and are the
 * pieces a native app would reuse.
 */

(function () {
  'use strict';

  const FORMAT_NAME = 'hyperaudio';
  const FORMAT_VERSION = '1.3'; // 1.3: optional provenance.seconds/device (spec § 3.5); 1.2: kind "none", envelope preservation, pinned path/caps (spec § 8)
  const READER_MAJOR = 1;
  const CONTAINER_MIMETYPE = 'application/vnd.hyperaudio+zip';
  const FILE_EXTENSION = '.hyperaudio';

  const ENTRY = {
    mimetype: 'mimetype',
    json: 'hyperaudio.json',
    html: 'transcript.html',
    original: 'transcript.original.json',
    captions: 'captions.vtt',
  };
  const MEDIA_DIR = 'media/';

  // Embedder link schemes (#449's bridge, extended to media): a native
  // wrapper that serves media over its own URL scheme declares those schemes
  // here, and kind-"link" media accepts them wherever http(s) is accepted.
  // Embedder-scheme links are the embedder's responsibility: they are never
  // cached into the OPFS working copy (see exportProjectInner), so the
  // project stays kind "link" and the media bytes live only on the native
  // side — the embedder owns that URL's stability across renames, moves and
  // relaunches (spec § 7.2).
  function embedderLinkSchemes() {
    // Reached from the pure layer (validateProjectJson) — globalThis, not
    // window, so the node context (module.exports of `pure`) stays clean.
    const declared = globalThis.hyperaudioLinkSchemes;
    return Array.isArray(declared) ? declared : [];
  }
  function isEmbedderLinkUrl(src) {
    return typeof src === 'string' && embedderLinkSchemes().some((s) => src.startsWith(s));
  }
  function isLinkUrl(src) {
    return typeof src === 'string' && (/^https?:/i.test(src) || isEmbedderLinkUrl(src));
  }
  // A host's URL for a File the user chose in an import dialog, or null. The
  // host keeps the media itself and serves it over a scheme it declared, so a
  // project imported with local media should be a link to the host's copy,
  // not a second copy in the editor's storage. The optional, synchronous
  // hook window.hyperaudioMediaUrl(file) answers, in the arrangement of
  // hyperaudioMediaInfo and hyperaudioMediaPoster (#744, #781): no hook, a throw,
  // or anything but a URL on a declared scheme means the blob URL as before.
  function hostMediaUrl(file) {
    try {
      const hook = typeof window !== 'undefined' ? window.hyperaudioMediaUrl : undefined;
      const url = typeof hook === 'function' && file ? hook(file) : null;
      return isEmbedderLinkUrl(url) ? url : null;
    } catch (e) {
      return null;
    }
  }

  // Reader security (spec § 10): cap on text entries before/after inflating
  // (anti zip-bomb — an hour of speech is hundreds of KB, 50 MB is generous).
  const TEXT_ENTRY_MAX_BYTES = 50 * 1024 * 1024;

  // App-side soft warning thresholds for zipping media in memory (JSZip buffers
  // the archive): warn, never block — a student must always be able to take
  // their work out of the browser.
  const LARGE_MEDIA_WARN_BYTES = 500 * 1024 * 1024;
  const LARGE_MEDIA_WARN_BYTES_LOWMEM = 200 * 1024 * 1024;

  const WORK_DIR = 'work';
  // The project library (#456): every project lives in work/<projectId>/ and
  // library.json at the OPFS root is the index the side panel lists — {id,
  // name, starred, createdAt, modifiedAt, lastDraftAt, lastSavedAt, media
  // meta, summary, topics}. The index replaced the localStorage boot hint:
  // boot reads it and restores the most recently edited project.
  //
  // Each project dir holds TWO states, mirroring Glider's document model:
  //   saved.json  — the state the user last committed with Save (⌘S). Save is
  //                 a silent OPFS write, never a download; a future format
  //                 revision records each manual save as a version.
  //   draft.json  — the autosave scratch (Glider's RecoveryStore analog):
  //                 written debounced on edit so switching projects, crashes
  //                 and closes lose nothing, while the project honestly stays
  //                 DIRTY until a real Save. Deleted by Save.
  // transcript.original.json and media/ sit beside them, shared by both.
  // Taking a .hyperaudio OUT of the browser is a separate explicit Export —
  // the only path that downloads.
  const SAVED_FILE = 'saved.json';
  const DRAFT_FILE = 'draft.json';
  const LIBRARY_FILE = 'library.json';
  // Index writes are read-modify-write on one JSON file, so they serialize
  // under one origin-global Web Lock; each project's working copy has its own
  // per-project lock (#450's slot made per-project): the owning tab gets
  // autosave, another tab on the SAME project keeps full editing but no slot
  // (bannered honestly), and the lock's queue promotes it when the owner
  // closes or switches away. Two tabs on different projects both own theirs.
  const LIBRARY_LOCK = 'hyperaudio:library';
  const PROJECT_LOCK_PREFIX = 'hyperaudio:project:';
  // Pre-#456 single-slot layout (work/snapshot.json + root app-state.json):
  // never released — migrated into a project dir once, for dev working copies.
  const APP_STATE_FILE = 'app-state.json';

  /* ==========================================================================
   * 1. FORMAT — build/validate hyperaudio.json (pure)
   * ======================================================================== */

  // "major.minor" → {ok, major, minor, code?}. Malformed versions and majors
  // above the reader's are not loadable (ignore-unknown / reject-major, § 8).
  function checkFormatVersion(version) {
    if (typeof version !== 'string') return { ok: false, code: 'version-malformed' };
    const m = version.match(/^(\d+)\.(\d+)$/);
    if (m === null) return { ok: false, code: 'version-malformed' };
    const major = parseInt(m[1], 10);
    const minor = parseInt(m[2], 10);
    if (major > READER_MAJOR) return { ok: false, code: 'version-major', major, minor };
    return { ok: true, major, minor };
  }

  // Strip class pollution from transcript markup (playback highlighting,
  // contenteditable artifacts) while KEEPING the semantic "speaker" class —
  // htmlToJSON identifies speaker labels by it (span[data-m]:not(.speaker)),
  // so the blanket class strip the editor's getTranscriptData() applies
  // demoted every speaker to a plain word on each save/autosave round trip:
  // paragraphs lost their speaker names and restored labels lost their
  // styling and the Speakers toggle.
  function sanitizeTranscriptClasses(html) {
    return String(html).replace(/ class="([^"]*)"/g, (match, classes) =>
      (/(?:^|\s)speaker(?:\s|$)/.test(classes) ? ' class="speaker"' : ''));
  }

  // media.path MUST be media/<filename>: exactly one non-empty segment, no
  // separators of either convention, and the segment must not be the exact
  // traversal tokens "." or ".." (spec § 10.2, pinned in 1.2). A ".."
  // SUBSTRING in a normal filename ("mix..final.mp3") is legal — rejecting it
  // made conforming containers written elsewhere unreadable.
  function validateMediaPath(path) {
    if (typeof path !== 'string' || path.indexOf(MEDIA_DIR) !== 0) return false;
    const segment = path.slice(MEDIA_DIR.length);
    if (segment === '' || /[/\\]/.test(segment)) return false;
    if (segment === '.' || segment === '..') return false;
    return true;
  }

  // Writer-side mirror of the same rule (spec § 10.2): one portable segment.
  // Used everywhere a filename becomes a media/ entry, an OPFS name, or a
  // descriptor path — writer and reader MUST share the rule.
  function sanitizeMediaFilename(name) {
    let out = String(name === null || name === undefined ? '' : name)
      .replace(/[/\\]/g, '_').trim();
    if (out === '' || out === '.' || out === '..') out = 'media';
    return out;
  }

  // Validate a parsed hyperaudio.json before use (spec § 10.4). Returns
  // {ok, errors: [{code, message}]}; the first error's code drives the reader's
  // behaviour (reject vs recovery, § 4).
  function validateProjectJson(project) {
    const errors = [];
    const fail = (code, message) => { errors.push({ code, message }); };

    if (project === null || typeof project !== 'object') {
      fail('unreadable', 'not a JSON object');
      return { ok: false, errors };
    }
    if (project.format !== FORMAT_NAME) {
      fail('format', 'format is not "hyperaudio"');
    }
    const version = checkFormatVersion(project.formatVersion);
    if (!version.ok) {
      fail(version.code, `formatVersion "${project.formatVersion}" is not loadable`);
    }

    const media = project.media;
    if (media === null || typeof media !== 'object') {
      fail('media', 'missing media descriptor');
    } else if (media.kind === 'original') {
      if (!validateMediaPath(media.path)) {
        fail('media-path', `media.path "${media.path}" violates the media/<filename> pattern`);
      }
    } else if (media.kind === 'link') {
      if (!isLinkUrl(media.url)) { // http(s) or a declared embedder scheme
        fail('media', 'media.kind "link" requires an http(s) url');
      }
    } else if (media.kind === 'none') {
      // a text-only project (spec § 7.2.2): nothing further to validate
    } else {
      fail('media-kind', `unknown media.kind "${media && media.kind}"`);
    }

    const transcript = project.transcript;
    if (transcript === null || typeof transcript !== 'object' || !Array.isArray(transcript.words)) {
      fail('transcript', 'missing transcript.words');
    } else {
      const badWord = transcript.words.find((w) =>
        w === null || typeof w !== 'object'
        || typeof w.text !== 'string'
        || !Number.isFinite(w.start) || !Number.isFinite(w.end)
        || w.start < 0 || w.end < w.start);
      if (badWord !== undefined) {
        fail('transcript', 'transcript.words contains an invalid word entry');
      }
      if (transcript.paragraphs !== undefined && !Array.isArray(transcript.paragraphs)) {
        fail('transcript', 'transcript.paragraphs is not an array');
      }
    }

    return { ok: errors.length === 0, errors };
  }

  // The >= 1 paragraph normaliser (#492) lives in html-json-converter.js: a
  // plain global in the browser (it loads first), a require in the node
  // pure-layer tests — buildProjectJson is exported to those, so the invariant
  // has to hold on both sides or "writers emit at least one paragraph" is only
  // half true. Resolved once; null only if the converter is missing entirely,
  // and every caller below falls back to what it did before.
  const paragraphNormalizer = (function () {
    if (typeof normalizeTranscriptParagraphs === 'function') return normalizeTranscriptParagraphs;
    if (typeof require === 'function') {
      try {
        return require('./html-json-converter.js').normalizeTranscriptParagraphs || null;
      } catch (e) {
        return null;
      }
    }
    return null;
  })();

  // Assemble a complete hyperaudio.json object from gathered state. Defaults
  // (space: true, struck: false) are already omitted by htmlToJSON; times are
  // seconds throughout (the DOM's data-m/data-d are ms — ms = round(s × 1000)).
  function buildProjectJson(state) {
    // Round-trip preservation (spec § 8.1, normative since 1.2): start from
    // the opened envelope and overwrite only editor-owned fields — including
    // INSIDE known objects, where unknown keys are merged, not replaced.
    // Rebuilding from scratch destroyed the very fields readers are told to
    // ignore-and-tolerate.
    const base = state.envelope !== null && state.envelope !== undefined
      ? structuredClone(state.envelope) : {};
    const baseOptions = (base.options !== null && typeof base.options === 'object') ? base.options : {};
    const baseTexts = (base.texts !== null && typeof base.texts === 'object') ? base.texts : {};
    const project = Object.assign(base, {
      format: FORMAT_NAME,
      formatVersion: FORMAT_VERSION,
      generator: {
        name: 'hyperaudio-lite-editor',
        version: state.generatorVersion || '',
      },
      created: state.created,
      modified: state.modified,
      media: state.media,
      options: Object.assign({}, baseOptions, {
        gapRemoval: state.options.gapRemoval,
        captions: Object.assign({}, baseOptions.captions, {
          updateFromTranscript: state.options.updateCaptionsFromTranscript !== false,
          speakers: Array.isArray(state.options.captionSpeakers) ? state.options.captionSpeakers : [],
        }),
        view: Object.assign({}, baseOptions.view, state.options.view),
      }),
      texts: Object.assign({}, baseTexts, {
        title: state.texts.title || '',
        language: state.texts.language || '',
        summary: state.texts.summary || '',
        topics: Array.isArray(state.texts.topics) ? state.texts.topics : [],
      }),
      // Writers emit at least one paragraph (§ 3.6, #492). One line covers
      // every path — the silent save, Export Project, the flattened export —
      // because they all assemble their JSON through here.
      transcript: (state.transcript !== null && state.transcript !== undefined
        && paragraphNormalizer !== null)
        ? paragraphNormalizer(state.transcript)
        : state.transcript,
    });
    // ...or a provenance chain and identifiers of its own (#668): a transcript
    // that came from elsewhere has no engine here and still has a history
    if (state.provenance && (state.provenance.engine || state.provenance.model || state.provenance.tpme)) {
      project.provenance = Object.assign({}, state.provenance);
      if (state.hasOriginal) {
        project.provenance.originalTranscript = ENTRY.original;
      }
    }
    return project;
  }

  function serializeProjectJson(project) {
    return JSON.stringify(project, null, 2);
  }

  /* --------------------------------------------------------------------------
   * Library index rules (#456) — pure, node-testable.
   * ------------------------------------------------------------------------ */

  // Panel order: last edited first, created date the fallback for entries
  // that have never been written to.
  function sortLibraryEntries(entries) {
    return entries.slice().sort((a, b) =>
      (b.modifiedAt || b.createdAt || 0) - (a.modifiedAt || a.createdAt || 0));
  }

  // Boot restores the project you were last LOOKING AT, which is not the same
  // as the last one written. modifiedAt is stamped by writes, so simply
  // opening a project to read it left it invisible to the boot order — and
  // switching away from A to B flushes A's pending draft, stamping A as the
  // newest, so a reload landed back on the project you had just left.
  // lastActiveAt is stamped when a project BECOMES current. Entries written
  // before this field fall back to modifiedAt, so an existing library keeps
  // its previous ordering rather than jumping to the bottom.
  //
  // A recorded 0 means never active (a project added to Recents without being
  // opened, #693): it sorts oldest, where a missing stamp falls back.
  function sortByLastActive(entries) {
    const key = (e) => (typeof e.lastActiveAt === 'number'
      ? e.lastActiveAt : (e.modifiedAt || e.createdAt || 0));
    return entries.slice().sort((a, b) => key(b) - key(a));
  }

  // The deterministic per-project "dirty" rule (#456, Glider-matched): a
  // draft has been written since the last manual Save. A never-saved project
  // (fresh transcription) is dirty; an opened .hyperaudio starts clean (the
  // file IS the saved state).
  // Best-effort: a project the library has no entry for yet (a birth, before
  // its first write) gets its stamp when that write creates the entry.
  function markProjectActive(id) {
    if (!opfsAvailable || id === null) return;
    const now = Date.now();
    updateLibrary((lib) => {
      const entry = lib.projects.find((p) => p.id === id);
      if (entry !== undefined) entry.lastActiveAt = now;
    }).catch((e) => console.warn('hyperaudio-save: marking the project active failed', e));
  }

  function isEntryDirty(entry) {
    return (entry.lastDraftAt || 0) > (entry.lastSavedAt || 0);
  }

  // Identity is OPFS-native (#456): a generated id names the work/<id>/ dir
  // and the per-project lock — none of the file↔workdir matching hazards;
  // opening the same .hyperaudio twice simply makes two entries.
  function newProjectId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /* ==========================================================================
   * 2. CONTAINER — zip/unzip (pure; JSZip implementation injected)
   * ======================================================================== */

  // Build the container. files: {json, html, originalJson?, captionsVtt?,
  // media?: {name, data}}. The mimetype entry goes FIRST and STORED so the MIME
  // type sits at byte offset 38 (EPUB convention, § 2.1); the media entry is
  // STORED because media formats are already compressed.
  function zipProject(files, JSZipImpl, outType, onUpdate) {
    const zip = new JSZipImpl();
    // Order matters for hosts, not for readers (§ 2.3; readers are
    // path-addressed and MUST NOT depend on order beyond mimetype).
    // mimetype first for magic-byte sniffing, then the MEDIA — which never
    // changes after import — and only then the entries rewritten on every
    // save. That puts the mutable bytes in the archive's TAIL: a transcript
    // edit rewrites a few KB there instead of shifting a multi-GB member,
    // which is what block-level delta sync (Dropbox, OneDrive) and
    // byte-range media serving both need to stay cheap.
    zip.file(ENTRY.mimetype, CONTAINER_MIMETYPE, { compression: 'STORE' });
    if (files.media) {
      zip.file(MEDIA_DIR + sanitizeMediaFilename(files.media.name), files.media.data, { compression: 'STORE', binary: true });
    }
    zip.file(ENTRY.json, files.json);
    if (files.html) zip.file(ENTRY.html, files.html);
    if (files.originalJson) zip.file(ENTRY.original, files.originalJson);
    if (files.captionsVtt) zip.file(ENTRY.captions, files.captionsVtt);
    // onUpdate is JSZip's own progress callback (second argument to
    // generateAsync) — optional so the node pure-layer tests call this
    // unchanged. Packing the media dominates the wait, so this is the only
    // step that can report a real percentage rather than a spinner (#502).
    return zip.generateAsync({
      type: outType || 'uint8array',
      compression: 'DEFLATE',
      streamFiles: true,
    }, typeof onUpdate === 'function' ? onUpdate : undefined);
  }

  // Whitelist-read of a container (spec § 10.1): only entries with known names
  // are ever read; everything else is ignored. Returns {project, htmlText,
  // captionsVtt, originalText, mediaData, warnings} — or {recovered: true,
  // htmlText, ...} when hyperaudio.json is missing/unreadable but the HTML
  // compatibility copy can be used (spec § 4 recovery). Throws {code, message}
  // on rejection (version-major, media-kind, unreadable, entry-too-large).
  async function unzipProject(data, JSZipImpl, onMediaProgress) {
    const rejection = (code, message) => {
      const err = new Error(message);
      err.code = code;
      return err;
    };

    let zip;
    try {
      zip = await JSZipImpl.loadAsync(data);
    } catch (e) {
      throw rejection('unreadable', 'not a readable zip archive');
    }

    const warnings = [];

    async function readTextEntry(name) {
      const entry = zip.file(name);
      if (entry === null) return null;
      // Size cap before inflating when the metadata is available, and again
      // after as a backstop (spec § 10.3).
      const declared = entry._data && entry._data.uncompressedSize;
      if (typeof declared === 'number' && declared > TEXT_ENTRY_MAX_BYTES) {
        throw rejection('entry-too-large', `${name} exceeds the ${TEXT_ENTRY_MAX_BYTES} byte cap`);
      }
      const bytes = await entry.async('uint8array');
      if (bytes.byteLength > TEXT_ENTRY_MAX_BYTES) {
        throw rejection('entry-too-large', `${name} exceeds the ${TEXT_ENTRY_MAX_BYTES} byte cap`);
      }
      // The cap is UTF-8 BYTES and decoding is fatal (spec § 10.3, 1.2):
      // text.length counted UTF-16 units, so multibyte text could blow past
      // the cap, and invalid UTF-8 silently decoded to replacement characters
      // here while native readers rejected the same file.
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        throw rejection('entry-invalid-utf8', `${name} is not valid UTF-8`);
      }
    }

    const mimetypeText = await readTextEntry(ENTRY.mimetype);
    if (mimetypeText === null) {
      warnings.push('missing mimetype entry (tolerated)');
    } else if (mimetypeText.trim() !== CONTAINER_MIMETYPE) {
      warnings.push('unexpected mimetype entry (tolerated)');
    }

    const htmlText = await readTextEntry(ENTRY.html);
    // A container's captions.vtt may carry a metadata block after WEBVTT
    // (FADGI, #673, written by the flattened export). It is provenance for
    // whoever unpacks the container, not caption content: the store the
    // editor keeps stays plain, as it always has (#536), so the block is
    // stripped here, once, on the way in.
    const captionsVtt = plainCaptionsVtt(await readTextEntry(ENTRY.captions));
    const originalText = await readTextEntry(ENTRY.original);
    const jsonText = await readTextEntry(ENTRY.json);

    let project = null;
    if (jsonText !== null) {
      try {
        project = JSON.parse(jsonText);
      } catch (e) {
        project = null;
      }
    }

    const recover = (why) => {
      if (htmlText === null) {
        throw rejection('unreadable', why + ' and no transcript.html to recover from');
      }
      warnings.push(why + ' — recovered from transcript.html');
      return { recovered: true, project: null, htmlText, captionsVtt, originalText, mediaData: null, mediaEntryName: null, warnings };
    };

    if (project === null) {
      return recover('hyperaudio.json missing or unparseable');
    }

    const validation = validateProjectJson(project);
    if (!validation.ok) {
      const codes = validation.errors.map((e) => e.code);
      // reject-major and unknown media.kind are hard refusals (spec § 8, § 7.3)
      // — never silently recovered, the user needs the real message.
      if (codes.indexOf('version-major') !== -1) {
        throw rejection('version-major', 'this project requires a newer version of the editor');
      }
      if (codes.indexOf('media-kind') !== -1) {
        throw rejection('media-kind', 'this project uses a media format this editor does not support yet');
      }
      return recover('hyperaudio.json failed validation (' + codes.join(', ') + ')');
    }

    let mediaData = null;
    let mediaEntryName = null;
    if (project.media.kind === 'original') {
      const mediaEntry = zip.file(project.media.path);
      if (mediaEntry === null) {
        warnings.push('declared media entry is missing — media unavailable');
      } else {
        // spec § 7.1 (1.2): the media entry MUST be STORED — a compressed
        // media entry defeats § 10.3's size accounting. JSZip only exposes
        // the method via _data (private); the unit suite pins this so a
        // JSZip upgrade that moves it fails loudly, and absence of the
        // field fails open (no false rejections).
        const comp = mediaEntry._data && mediaEntry._data.compression;
        if (comp && comp.magic && comp.magic !== '\x00\x00') {
          throw rejection('media-compressed', 'the media entry is compressed; the format requires STORE');
        }
        // Extracting the media is the long pole on the way in, and the only
        // step that can report a real percentage (#503).
        mediaData = await mediaEntry.async('uint8array',
          typeof onMediaProgress === 'function' ? onMediaProgress : undefined);
        mediaEntryName = project.media.path.slice(MEDIA_DIR.length);
      }
    }

    return { recovered: false, project, htmlText, captionsVtt, originalText, mediaData, mediaEntryName, warnings };
  }

  /* --------------------------------------------------------------------------
   * texts.language is a BCP-47 tag (spec § 3.4: "it", "en-GB"). What the
   * engines report is whatever their language picker SHOWED — "English",
   * "Automatic language detection" — and that label was being saved as the
   * tag. Anything keyed on the language then found nothing: the caption
   * generator looked its abbreviations up under "english" (#662) and "Dr."
   * went on ending sentences in English projects.
   *
   * One reader for both: a code in any of the engines' spellings ("en",
   * "en_us", "EN-gb") becomes a tag, a language NAME becomes its code, and
   * what is neither ("Auto-detect", "xx", "multi") is unknown, ''.
   * ------------------------------------------------------------------------ */
  const LANGUAGE_NAMES = [
    [/\b(english)\b/i, 'en'], [/\b(german|deutsch)\b/i, 'de'], [/\b(french|fran[cç]ais)\b/i, 'fr'],
    [/\b(spanish|espa[nñ]ol|castilian)\b/i, 'es'], [/\b(italian|italiano)\b/i, 'it'],
    [/\b(portuguese|portugu[eê]s)\b/i, 'pt'], [/\b(dutch|nederlands|flemish)\b/i, 'nl'],
    [/\b(swedish)\b/i, 'sv'], [/\b(danish)\b/i, 'da'], [/\b(norwegian)\b/i, 'no'], [/\b(finnish)\b/i, 'fi'],
    [/\b(polish)\b/i, 'pl'], [/\b(czech)\b/i, 'cs'], [/\b(romanian)\b/i, 'ro'], [/\b(hungarian)\b/i, 'hu'],
    [/\b(greek)\b/i, 'el'], [/\b(turkish)\b/i, 'tr'], [/\b(russian)\b/i, 'ru'], [/\b(ukrainian)\b/i, 'uk'],
    [/\b(catalan)\b/i, 'ca'], [/\b(indonesian)\b/i, 'id'], [/\b(hindi)\b/i, 'hi'], [/\b(arabic)\b/i, 'ar'],
    [/\b(hebrew)\b/i, 'he'], [/\b(japanese)\b/i, 'ja'], [/\b(korean)\b/i, 'ko'], [/\b(chinese|mandarin)\b/i, 'zh'],
  ];
  const NOT_A_LANGUAGE = ['xx', 'auto', 'multi', 'und', 'mul'];
  function languageTag(value) {
    const text = String(value === undefined || value === null ? '' : value).trim();
    if (text === '') return '';
    const code = /^([A-Za-z]{2,3})(?:[-_]([A-Za-z0-9]{2,8}))*$/.exec(text);
    if (code !== null) {
      const primary = code[1].toLowerCase();
      if (NOT_A_LANGUAGE.indexOf(primary) !== -1) return '';
      const rest = text.split(/[-_]/).slice(1)
        .map((part) => (part.length === 2 ? part.toUpperCase() : part));
      return [primary].concat(rest).join('-');
    }
    const named = LANGUAGE_NAMES.find(([pattern]) => pattern.test(text));
    return named !== undefined ? named[1] : '';
  }

  // FADGI's metadata (#673) removed. Version 1.0 put it in the WebVTT header
  // block, every line between the WEBVTT line and the first blank line, and
  // the whole header block goes. Version 2.0 (#854) puts it in a NOTE block
  // before the first cue, and that block goes too, known by its File Creator
  // line, so anyone's own NOTE blocks stay. Everything else is kept exactly.
  // null stays null.
  function plainCaptionsVtt(vtt) {
    if (typeof vtt !== 'string') return vtt;
    const m = /^(\uFEFF?WEBVTT[^\r\n]*)(\r?\n)/.exec(vtt);
    if (m === null) return vtt;
    const rest = vtt.slice(m[0].length);
    const blank = rest.search(/\r?\n\r?\n|^\r?\n/);
    if (blank === -1) return vtt;                       // header lines and nothing else: leave it
    const headerEnd = rest.startsWith(m[2]) ? 0 : rest.indexOf(m[2] + m[2]) + m[2].length;
    return withoutFadgiNote(m[1] + m[2] + rest.slice(headerEnd));
  }

  // The first NOTE block before the first cue that carries a File Creator
  // line, removed with the blank line after it.
  function withoutFadgiNote(vtt) {
    const note = /\r?\n\r?\nNOTE(?=\r?\n)/g;    // a blank line, then NOTE on its own
    let found;
    while ((found = note.exec(vtt)) !== null) {
      const start = found.index + found[0].length - 'NOTE'.length;
      const before = vtt.slice(0, start);
      if (before.includes('-->')) return vtt;           // past the first cue
      const end = /\r?\n\r?\n/g;
      end.lastIndex = start;
      const close = end.exec(vtt);
      const block = vtt.slice(start, close === null ? vtt.length : close.index);
      if (!/^File Creator: /m.test(block)) continue;
      return before + (close === null ? '' : vtt.slice(close.index + close[0].length));
    }
    return vtt;
  }

  /* ==========================================================================
   * Exports for node --test (pure layers only), then browser-only code.
   * ======================================================================== */

  const pure = {
    FORMAT_NAME, FORMAT_VERSION, CONTAINER_MIMETYPE, ENTRY, MEDIA_DIR,
    TEXT_ENTRY_MAX_BYTES,
    checkFormatVersion, validateMediaPath, sanitizeMediaFilename, validateProjectJson,
    sanitizeTranscriptClasses,
    buildProjectJson, serializeProjectJson,
    sortLibraryEntries, isEntryDirty, newProjectId,
    zipProject, unzipProject, languageTag, plainCaptionsVtt,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = pure;
  }
  if (typeof document === 'undefined' || typeof navigator === 'undefined') {
    return; // node context: pure layers only
  }

  /* ==========================================================================
   * 3. OPFS — work/ is the exploded container; autosave; dirty state
   * ======================================================================== */

  const opfsAvailable = !!(navigator.storage && navigator.storage.getDirectory
    && typeof FileSystemFileHandle !== 'undefined'
    && FileSystemFileHandle.prototype.createWritable);

  async function getWorkRoot(create) {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(WORK_DIR, { create: !!create });
  }

  async function getProjectDir(id, create) {
    const work = await getWorkRoot(create);
    return work.getDirectoryHandle(id, { create: !!create });
  }

  async function writeFileTo(dir, name, data) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(data);
    } catch (e) {
      // a write that fails (a full disk) is abandoned, not left half open
      try { await writable.abort(); } catch (_) { /* already gone */ }
      throw e;
    }
    await writable.close();
  }

  async function fileOrNull(dir, name) {
    try {
      return await (await dir.getFileHandle(name)).getFile();
    } catch (e) {
      return null;
    }
  }

  async function readTextFrom(dir, name) {
    try {
      const handle = await dir.getFileHandle(name);
      const file = await handle.getFile();
      return await file.text();
    } catch (e) {
      return null;
    }
  }

  async function readMediaFileFromProject(id, filename) {
    try {
      const dir = await getProjectDir(id, false);
      const mediaDir = await dir.getDirectoryHandle('media');
      const handle = await mediaDir.getFileHandle(filename);
      const file = await handle.getFile();
      // an empty file is what a write cut short leaves behind (#738): missing
      return file.size > 0 ? file : null;
    } catch (e) {
      return null;
    }
  }

  async function deleteProjectDir(id) {
    try {
      const work = await getWorkRoot(false);
      await work.removeEntry(id, { recursive: true });
    } catch (e) { /* nothing to delete */ }
  }

  /* The rest of the storage surface (#586). Everything the editor does to
   * storage goes through this handful of functions rather than traversing
   * OPFS at the call site — which a dozen places used to do. That keeps the
   * surface honest and small (root files; project directories with an
   * optional media/ subdirectory), and it is the precondition for ever
   * letting a host inject its own backend. It is NOT that interface yet: no
   * injection point is exposed here, deliberately, until a host needs one.
   *
   * Contract worth stating even now: writes replace ATOMICALLY. readLibrary
   * reads library.json without a lock precisely because createWritable swaps
   * on close, so a torn read is impossible. */
  const storageRoot = () => navigator.storage.getDirectory();

  async function readRootText(name) {
    try {
      return await readTextFrom(await storageRoot(), name);
    } catch (e) {
      return null;
    }
  }

  async function deleteRootEntry(name, recursive) {
    try {
      await (await storageRoot()).removeEntry(name, { recursive: recursive === true });
    } catch (e) { /* nothing to delete */ }
  }

  async function getMediaDir(id, create) {
    const dir = await getProjectDir(id, create);
    return dir.getDirectoryHandle('media', { create: !!create });
  }

  // The project's media as a File — one media per project, so the first file
  // in the directory IS the media. null when the project has none stored.
  async function firstMediaFileOf(id) {
    try {
      const mediaDir = await getMediaDir(id, false);
      for await (const [, handle] of mediaDir.entries()) {
        if (handle.kind === 'file') return await handle.getFile();
      }
    } catch (e) { /* no media directory */ }
    return null;
  }

  // One media per project: drop anything that is not the file being kept.
  async function pruneMediaExcept(id, keepName) {
    try {
      const mediaDir = await getMediaDir(id, true);
      for await (const name of mediaDir.keys()) {
        if (name !== keepName) await mediaDir.removeEntry(name).catch(() => {});
      }
      return mediaDir;
    } catch (e) {
      return null;
    }
  }

  async function copyMediaTo(srcDir, dstId) {
    try {
      const srcMedia = await srcDir.getDirectoryHandle('media');
      const dstMedia = await getMediaDir(dstId, true);
      for await (const [name, handle] of srcMedia.entries()) {
        if (handle.kind === 'file') await writeFileTo(dstMedia, name, await handle.getFile());
      }
    } catch (e) { /* no media to copy */ }
  }

  async function deleteWorkEntry(name, options) {
    try {
      const work = await getWorkRoot(false);
      await work.removeEntry(name, options || undefined);
    } catch (e) { /* nothing to delete */ }
  }

  async function deleteProjectEntry(id, name, options) {
    try {
      const dir = await getProjectDir(id, false);
      await dir.removeEntry(name, options || undefined);
    } catch (e) { /* nothing to delete */ }
  }
  // Absent is fine; anything else is the caller's failure to handle (#659).
  async function deleteProjectEntryStrict(id, name) {
    const dir = await getProjectDir(id, false);
    try {
      await dir.removeEntry(name);
    } catch (e) {
      if (e && e.name === 'NotFoundError') return;
      throw e;
    }
  }

  /* --------------------------------------------------------------------------
   * The library index — library.json at the OPFS root. Reads are lock-free
   * (a torn read is impossible: createWritable swaps atomically on close);
   * writes are read-modify-write and serialize under the origin-global
   * LIBRARY_LOCK so two tabs editing different projects can't lose each
   * other's index updates. Every change notifies this tab's panel directly
   * and other tabs over a BroadcastChannel.
   * ------------------------------------------------------------------------ */

  async function readLibrary() {
    try {
      const text = await readRootText(LIBRARY_FILE);
      const lib = text !== null ? JSON.parse(text) : null;
      if (lib === null || typeof lib !== 'object' || !Array.isArray(lib.projects)) {
        return { projects: [] };
      }
      return lib;
    } catch (e) {
      return { projects: [] };
    }
  }

  async function updateLibrary(mutate) {
    const run = async () => {
      const lib = await readLibrary();
      mutate(lib);
      await writeFileTo(await storageRoot(), LIBRARY_FILE, JSON.stringify(lib));
      return lib;
    };
    let lib;
    if ('locks' in navigator) {
      lib = await navigator.locks.request(LIBRARY_LOCK, run);
    } else {
      lib = await run();
    }
    syncProjectsHint(lib);
    notifyLibraryChanged(false);
    return lib;
  }

  // Synchronous boot hint (#473): OPFS can only be probed async, so the next
  // page load needs a sync signal that a project will replace the demo —
  // the inline head script hides the transcript on it before first paint.
  // Maintained here at the single write choke point; re-synced at boot so a
  // cleared localStorage heals after one flash.
  function syncProjectsHint(lib) {
    try {
      if (lib.projects.length > 0) {
        localStorage.setItem('hyperaudioHasProjects', '1');
      } else {
        localStorage.removeItem('hyperaudioHasProjects');
      }
    } catch (e) { /* private mode */ }
  }

  // Reveal the transcript hidden by the inline anti-flash script (#473).
  // Called on EVERY bootLibrary exit — restored, empty library, or failed
  // restore falling back to the demo.
  function revealTranscript() {
    document.documentElement.classList.remove('ha-restoring');
  }

  // The panel (hyperaudio-library.js) re-renders on this event; the channel
  // keeps a second tab's panel honest when this one writes the index.
  const libraryChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('hyperaudio:library') : null;
  function notifyLibraryChanged(fromRemote) {
    document.dispatchEvent(new CustomEvent('hyperaudioLibraryChanged'));
    if (fromRemote !== true && libraryChannel !== null) {
      libraryChannel.postMessage('changed');
    }
  }
  if (libraryChannel !== null) {
    libraryChannel.onmessage = () => notifyLibraryChanged(true);
  }

  // Per-project dirty (#456): the current project's index entry decides; a
  // tab without the project's lock falls back to its own session flag (its
  // edits never reach the working copy, so the index can't speak for it).
  async function isDirty() {
    if (!session.active) return false;
    if (!opfsAvailable || session.projectId === null || !hasProjectLock) return sessionEdited;
    const lib = await readLibrary();
    const entry = lib.projects.find((p) => p.id === session.projectId);
    return entry !== undefined ? isEntryDirty(entry) : sessionEdited;
  }

  /* ==========================================================================
   * 4. BRIDGE — the only layer that touches the editor's DOM
   * ======================================================================== */

  // Everything the module knows about the open project. Hydrated on new
  // transcript (hyperaudioInit), on open, on boot restore, and on a library
  // switch (#456).
  const session = {
    active: false,
    projectId: null,    // work/<projectId>/ this session writes to (#456); null = nowhere (demo, or deleted-but-on-screen)
    created: null,
    provenance: null,   // {engine, model, transcribedAt}
    provenanceAt: 0,    // when the engine reported it (staleness guard)
    language: '',
    mediaFile: null,    // the original File, captured at import
    mediaFileFromUrl: null, // set when mediaFile was fetched from this remote URL (embed, § 7.2)
    pendingReconcile: null, // media descriptor awaiting reconciliation (§ 7.3)
    hasOriginal: false,
    originalJson: null, // the origin as serialized JSON (in-memory copy; work/ holds it across reloads)
    title: '',          // project title; the legacy title field is gone (#439), so
                        // the session carries it across gather/apply (#449 adds UI)
    envelope: null,     // the opened project's raw parsed hyperaudio.json —
                        // rewrites start from it so unknown fields survive
                        // the round trip (spec § 8.1, normative since 1.2)
  };
  let suppressCapture = false; // true while apply() replays a loaded project
  // Synchronous "undownloaded changes" flag (#448's markEdited in embryo):
  // isDirty() is async (OPFS timestamps), but the Recents-switch guard must
  // decide inside a click handler. Set on every capture trigger and on a new
  // transcription; cleared on save-download, open, and session end.
  let sessionEdited = false;
  // True while onNewTranscript is birthing a project. The engines dispatch
  // hyperaudioGenerateCaptionsFromTranscript right after hyperaudioInit as
  // part of a transcription landing; counting that pass as an edit left the
  // Save button dirty after every transcription even though the birth commit
  // (which gathers AFTER the captions are generated) matches the screen.
  let birthInProgress = false;
  // Lifecycle guards (#448): generations decide whether an async completion
  // may still be applied; in-flight flags serialize container/snapshot work.
  let editGeneration = 0;      // bumps on every edit signal
  let identityGeneration = 0;  // bumps when a DIFFERENT document commits
  let saveInFlight = false;

  // The last committed state's signature, so an undo that lands the editor
  // EXACTLY back on it can clear the dirty dot (the VS Code / NSDocument
  // semantics). sessionEdited alone can't express that — it's a monotone
  // edit-event flag with no notion of content equality. null = unknown (e.g.
  // a draft was restored, so the saved state isn't what's on screen); unknown
  // stays dirty, which is the previous behaviour.
  let savedSignature = null;
  // `modified` is stamped at every gather, so it would defeat any comparison.
  // Captions ride outside the project json: with sync OFF they are curated
  // content and part of the identity — undoing the transcript back while a
  // caption edit is pending is NOT clean. With sync ON the vtt is a pure
  // derivative of the transcript, regenerated on a deferred schedule (#517),
  // so comparing it would only race the regen queue — the transcript json
  // already carries the same information.
  function signatureFor(project, vtt) {
    project.modified = '';
    // What the player reports about the medium settles after metadata is in,
    // often after the project was signed — none of it is an edit. Left in,
    // a document back on its save never compared equal on a fresh page.
    if (project.media) {
      project.media = Object.assign({}, project.media, { durationSeconds: 0, hasVideo: null });
    }
    const syncOn = !!(project.options && project.options.captions
      && project.options.captions.updateFromTranscript !== false);
    return JSON.stringify(project) + '\u001f' + (syncOn ? '' : (vtt || ''));
  }
  function signatureOfParts(json, vtt) {
    return signatureFor(JSON.parse(json), vtt);
  }
  function stateSignature() {
    return signatureFor(buildProjectJson(gather()), getCaptionsVtt() || '');
  }

  // History and other same-document features must not infer identity from a
  // generic DOM refresh. Emit only beside identityGeneration commits.
  function signalDocumentIdentity(origin) {
    if (window.transcriptLifecycle
        && typeof window.transcriptLifecycle.signalIdentity === 'function') {
      window.transcriptLifecycle.signalIdentity(origin, {
        projectId: session.projectId,
      });
    }
  }
  // Snapshot writes serialize on a promise chain (#448: parallel writes could
  // interleave files from different states); calls landing while one is
  // running or queued coalesce into ONE queued follow-up, which re-gathers —
  // so the last write always holds the latest state.
  let snapshotChain = Promise.resolve();
  let snapshotQueued = false;
  let autosavePending = false; // an edit is debouncing toward a snapshot write
  // Whether THIS tab owns the CURRENT project's working copy (#450 made
  // per-project by #456). Browsers without Web Locks (pre-15.4 Safari) assume
  // single-tab ownership — the pre-#450 status quo, no worse.
  let hasProjectLock = false;
  let projectLockRelease = null; // resolving this releases the held lock
  let projectLockQueue = null;   // AbortController for the queued promotion request
  let autosaveTimer = null;

  function nowIso() {
    return new Date().toISOString();
  }

  // THE authoritative read of the transcript (#489): the live element's raw
  // innerHTML, or the caption-mode clone's, with only the class strip applied.
  // Nothing may transform it on the way in. htmlToJSON's selectors are
  // descendant-based, so a word span is found wherever editing has left it —
  // inside a wrapper the browser added, outside any <p> — and the JSON gets every
  // word. #486 briefly ran this through the canonical serializer instead, which
  // put the source of truth downstream of a presentation transform: two shapes
  // the serializer flattened stopped being cosmetic and started deleting words
  // from the container outright.
  //
  // NOT getTranscriptData(), whose blanket class strip destroys the speaker class.
  // The transcript element the editor's state is read from: the live one, or
  // the cached one while the caption editor has the screen. null when neither.
  function editorTranscriptRoot() {
    const el = document.querySelector('#hypertranscript');
    if (el !== null) return el;
    if (typeof transcriptCache !== 'undefined' && transcriptCache !== null) {
      return transcriptCache.querySelector('#hypertranscript');
    }
    return null;
  }

  function getEditorTranscriptHtml() {
    const el = document.querySelector('#hypertranscript');
    if (el !== null) return sanitizeTranscriptClasses(el.innerHTML);
    if (typeof transcriptCache !== 'undefined' && transcriptCache !== null) {
      const cached = transcriptCache.querySelector('#hypertranscript');
      if (cached !== null) return sanitizeTranscriptClasses(cached.innerHTML);
    }
    return typeof getTranscriptData === 'function' ? getTranscriptData() : '';
  }

  // The transcript JSON — the container's source of truth. One parse, one place.
  function getEditorTranscriptJson() {
    return htmlToJSON(getEditorTranscriptHtml());
  }

  // Word spans in a piece of transcript markup: <span> start tags carrying
  // data-m, less the speaker labels. Read off the tags rather than by parsing
  // the document (#734): this runs twice on every draft write, and two
  // DOMParser passes over a long transcript were most of that write's cost.
  // The markup is the editor's own or jsonToHTML's, attributes always quoted.
  const wordSpanCount = (html) => {
    try {
      const tags = String(html).match(/<span\b[^>]*>/gi) || [];
      let count = 0;
      for (const tag of tags) {
        if (!/\sdata-m\s*=/i.test(tag)) continue;
        const cls = /\sclass\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
        if (cls !== null && /(^|\s)speaker(\s|$)/.test(cls[2] !== undefined ? cls[2] : cls[3])) continue;
        count += 1;
      }
      return count;
    } catch (e) {
      return -1; // unknown; the invariant below treats that as "don't judge"
    }
  };

  // transcript.html is a PROJECTION of the JSON, not a second reading of the DOM
  // (§ 4 calls it the compatibility copy, generated from the same state in the
  // same save). jsonToHTML is the same writer the alignment path already uses, so
  // the two entries cannot disagree by construction — where two independent
  // derivations could, and § 4's anti-divergence rule would be a promise the code
  // had to keep rather than one it holds structurally.
  //
  // The invariant is checked rather than assumed: every word span in the DOM must
  // survive into the JSON, and every JSON word into the projection. On a mismatch
  // the raw source is written instead and the discrepancy logged — § 4's MAY/SHOULD
  // for exactly this case. A projection can hold nothing the JSON lost, so when the
  // parse or the projection is suspect, the unprojected markup is the only copy
  // left with every word in it. (§ 4 no longer claims this entry is an independent
  // witness in the normal case; that role went with the change, deliberately.)
  function projectTranscriptHtml(transcript, source) {
    const words = (transcript && transcript.words) || [];
    // no timed words yet — loader markup mid-transcription; pass it through as
    // before rather than projecting an empty article over it
    if (words.length === 0) return source;
    if (typeof jsonToHTML !== 'function') return source;

    const inDom = wordSpanCount(source);
    if (inDom >= 0 && inDom !== words.length) {
      console.warn('hyperaudio-save: transcript parse lost words —'
        + ` ${inDom} word spans in the editor, ${words.length} in the JSON.`
        + ' Writing the raw transcript markup so nothing is dropped from both.');
      return source;
    }

    const projected = jsonToHTML(transcript);
    const inProjection = wordSpanCount(projected);
    if (inProjection >= 0 && inProjection !== words.length) {
      console.warn('hyperaudio-save: transcript projection lost words —'
        + ` ${words.length} in the JSON, ${inProjection} in the generated HTML.`
        + ' Writing the raw transcript markup instead.');
      return source;
    }
    return projected;
  }

  function getCaptionsVtt() {
    const track = document.querySelector('#hyperplayer-vtt');
    if (track === null || !track.src || !track.src.startsWith('data:')) return '';
    try {
      return decodeURIComponent(track.src.split(',')[1] || '');
    } catch (e) {
      return '';
    }
  }

  function currentMediaDescriptor() {
    const player = document.querySelector('#hyperplayer');
    const duration = player && Number.isFinite(player.duration)
      ? Math.round(player.duration * 1000) / 1000 : 0;
    const src = player !== null ? player.src : '';
    // audio or video, once the player knows (metadata in); null until then
    const hasVideo = player !== null && player.readyState >= 1 ? player.videoWidth > 0 : null;
    if (isLinkUrl(src)) { // http(s) or a declared embedder scheme
      // The player is on a remote URL (URL-mode transcription): a File captured
      // for a PREVIOUS project is stale — the URL wins. The exception is a file
      // fetched from this very URL (opportunistic embed, § 7.2): that IS this
      // project's media and the save is self-contained.
      if (session.mediaFile !== null && session.mediaFileFromUrl === src) {
        const safeName = sanitizeMediaFilename(session.mediaFile.name);
        return {
          kind: 'original',
          path: MEDIA_DIR + safeName,
          url: null,
          filename: safeName,
          mimeType: session.mediaFile.type || '',
          durationSeconds: duration,
          sizeBytes: session.mediaFile.size,
          hasVideo,
        };
      }
      // Name link media from its URL leaf — otherwise a link-kind birth
      // falls through gather()'s title chain (title field → session.title →
      // media.filename → 'project') and every URL-mode transcription is
      // christened "project".
      return { kind: 'link', path: null, url: src, filename: mediaDisplayName2(src) || '', mimeType: '', durationSeconds: duration, sizeBytes: 0, hasVideo };
    }
    if (session.mediaFile !== null) {
      const safeName = sanitizeMediaFilename(session.mediaFile.name);
      return {
        kind: 'original',
        path: MEDIA_DIR + safeName,
        url: null,
        filename: safeName,
        mimeType: session.mediaFile.type || '',
        durationSeconds: duration,
        sizeBytes: session.mediaFile.size,
        hasVideo,
      };
    }
    if (src === '') {
      // No media at all (a text-only import): a "none" project (spec § 7.2.2)
      // — never a fabricated "original" descriptor pointing at nothing.
      return { kind: 'none', path: null, url: null, filename: '', mimeType: '', durationSeconds: 0, sizeBytes: 0 };
    }
    // Local media playing from a blob:/data: URL that we haven't captured yet
    // (e.g. a legacy Recents load) — resolveMediaFile() materialises it lazily.
    return { kind: 'original', path: MEDIA_DIR + 'media', url: null, filename: 'media', mimeType: '', durationSeconds: duration, sizeBytes: 0, hasVideo };
  }

  // Make sure we hold the media as a File. Captured at import normally; for
  // blob:/data: sources (legacy loads) fetch the player source once and name
  // it from the MIME type.
  async function resolveMediaFile() {
    const player = document.querySelector('#hyperplayer');
    const src = player !== null ? player.src : '';
    // A remote URL in the player means URL-mode: any previously captured File
    // belongs to an older project and must not be saved as this one's media.
    if (!src || isLinkUrl(src)) return null;
    if (session.mediaFile !== null) return session.mediaFile;
    try {
      const blob = await (await fetch(src)).blob();
      const ext = (blob.type.split('/')[1] || 'bin').split(';')[0];
      session.mediaFile = new File([blob], 'media.' + ext, { type: blob.type });
      return session.mediaFile;
    } catch (e) {
      return null;
    }
  }

  // Snapshot the full editor state for the writer. Pure DOM reads; the media
  // bytes themselves are handled separately (write-once / resolve-on-demand).
  // The project's title as the library shows it: the title field (#449),
  // the session's title, else the media's name — a link's URL leaf included,
  // so a project transcribed from a URL is named after its file. One rule,
  // shared with getProjectTitle, which used to fall back to the captured File
  // alone and so had NO name for URL-mode media: every download of a project
  // straight after transcribing from a URL was "hyperaudio-export.*".
  function projectDisplayTitle(media) {
    const titleField = document.querySelector('#project-title');
    if (titleField !== null && titleField.value.trim() !== '') return titleField.value.trim();
    if (session.title) return session.title;
    const descriptor = media || currentMediaDescriptor();
    return descriptor.filename || '';
  }

  function gather() {
    // One read of the DOM, parsed once; the HTML entry is projected from the
    // resulting JSON rather than read again (#489).
    const source = getEditorTranscriptHtml();
    // the JSON straight from the element the markup came from (#734), not
    // from parsing that markup back; the markup is kept for the projection's
    // word-count check and its fallback
    const root = editorTranscriptRoot();
    const transcript = htmlToJSON(root !== null ? root : source);
    const html = projectTranscriptHtml(transcript, source);
    const versionMeta = document.querySelector('meta[name="version"]');
    const summaryEl = document.getElementById('summary');
    const topicsEl = document.getElementById('topics');
    const media = currentMediaDescriptor();
    const title = projectDisplayTitle(media) || 'project';

    return {
      generatorVersion: versionMeta !== null ? versionMeta.content : '',
      envelope: session.envelope,
      created: session.created || nowIso(),
      modified: nowIso(),
      media,
      options: {
        gapRemoval: typeof window.getGapRemovalSettings === 'function'
          ? window.getGapRemovalSettings()
          : { enabled: false, thresholdMs: 500, bufferMs: 100 },
        updateCaptionsFromTranscript: typeof updateCaptionsFromTranscript !== 'undefined'
          ? updateCaptionsFromTranscript : true,
        // One speaker name per cue, in cue order (#536). The rows carry this
        // as an attribute and the captions file itself stays plain, so the
        // list has to travel beside it or a reload would lose it: the rows are
        // rebuilt from the saved VTT and the row cache is dropped.
        captionSpeakers: typeof window.captionSpeakerList === 'function'
          ? window.captionSpeakerList() : [],
        view: {
          showSpeakers: !!(document.querySelector('#show-speakers') || {}).checked,
          showTimecodes: !!(document.querySelector('#show-timecodes') || {}).checked,
        },
      },
      texts: {
        title,
        // a tag where the language can be read as one (spec § 3.4); a value
        // that cannot is kept as it came, rather than lost
        language: languageTag(session.language) || session.language || '',
        summary: summaryEl !== null ? summaryEl.textContent.trim() : '',
        topics: topicsEl !== null
          ? topicsEl.textContent.split(',').map((t) => t.trim()).filter((t) => t.length > 0)
          : [],
      },
      provenance: session.provenance,
      hasOriginal: session.hasOriginal,
      transcript,
      html,
    };
  }

  // Build the editor's transcript DOM from validated JSON — programmatically,
  // textContent only (spec § 10.5: never innerHTML on file data).
  function buildTranscriptDomFromJson(transcript) {
    const words = transcript.words || [];
    // >= 1 paragraph via the shared normaliser (#492) — the local
    // -Infinity/Infinity synthesis this replaces was a third answer to the
    // same question, and the three projections disagreed. The inline fallback
    // stays: readers MUST tolerate paragraph-less input, and this one runs
    // against file data.
    const paragraphs = (transcript.paragraphs && transcript.paragraphs.length > 0)
      ? transcript.paragraphs
      : (paragraphNormalizer !== null
        ? paragraphNormalizer(transcript).paragraphs
        : [{ start: -Infinity, end: Infinity, speaker: null }]);
    const article = document.createElement('article');
    const section = document.createElement('section');
    article.appendChild(section);

    // Assign EVERY word to exactly one paragraph (#488). The half-open range
    // filter this replaces (start >= pStart && start < pEnd) deleted words
    // silently: htmlToJSON derives a paragraph's end from its LAST word's end,
    // so a zero-duration final word (end == start == pEnd) failed its own
    // paragraph's range and never reached the DOM — and the next save then
    // wrote the transcript without it. Diarizer paragraph times that don't
    // exactly bracket word times stranded words the same way.
    //
    // Same rule jsonToHTML already applies (js/html-json-converter.js, #408):
    // a word belongs to the last paragraph that has started by the word's start
    // time; words before the first paragraph go to the first.
    const assignedWords = paragraphs.map(() => []);
    words.forEach((word) => {
      let idx = 0;
      let bestStart = -Infinity;
      paragraphs.forEach((paragraph, i) => {
        if (word.start >= paragraph.start && paragraph.start >= bestStart) {
          idx = i;
          bestStart = paragraph.start;
        }
      });
      assignedWords[idx].push(word);
    });

    paragraphs.forEach((paragraph, paragraphIndex) => {
      const p = document.createElement('p');
      const paragraphWords = assignedWords[paragraphIndex];
      if (paragraph.speaker) {
        const speaker = document.createElement('span');
        speaker.className = 'speaker';
        speaker.setAttribute('data-m', String(Math.max(0, Math.round(paragraph.start * 1000))));
        speaker.setAttribute('data-d', '0');
        speaker.textContent = '[' + paragraph.speaker + '] ';
        p.appendChild(speaker);
      }
      paragraphWords.forEach((word) => {
        const startMs = Math.round(word.start * 1000);
        const span = document.createElement('span');
        span.setAttribute('data-m', String(startMs));
        span.setAttribute('data-d', String(Math.max(0, Math.round(word.end * 1000) - startMs)));
        if (word.struck === true) span.style.textDecoration = 'line-through';
        span.textContent = word.text + (word.space === false ? '' : ' ');
        p.appendChild(span);
      });
      if (p.childNodes.length > 0) section.appendChild(p);
    });
    return article;
  }

  // Recovery sanitiser for transcript.html (spec § 10.5): allowlist rebuild —
  // article/section/p/span, data-m/data-d integers, class "speaker", the
  // line-through style. Everything else is dropped.
  function sanitizeTranscriptHtml(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const article = document.createElement('article');
    const section = document.createElement('section');
    article.appendChild(section);
    doc.querySelectorAll('p').forEach((sourceP) => {
      const p = document.createElement('p');
      sourceP.querySelectorAll('span[data-m]').forEach((sourceSpan) => {
        const m = parseInt(sourceSpan.getAttribute('data-m'), 10);
        const d = parseInt(sourceSpan.getAttribute('data-d'), 10);
        if (!Number.isFinite(m) || m < 0) return;
        const span = document.createElement('span');
        span.setAttribute('data-m', String(m));
        span.setAttribute('data-d', String(Number.isFinite(d) && d >= 0 ? d : 0));
        if (sourceSpan.classList.contains('speaker')) span.className = 'speaker';
        if (/line-through/.test(sourceSpan.getAttribute('style') || '')) {
          span.style.textDecoration = 'line-through';
        }
        span.textContent = sourceSpan.textContent;
        p.appendChild(span);
      });
      if (p.childNodes.length > 0) section.appendChild(p);
    });
    return article;
  }

  // The info modal's Transcription section is project-bound (#456): rebuilt
  // here from the loaded project's STORED provenance whenever a project takes
  // the editor (apply below, import reset in onNewTranscript). Since format
  // 1.3 the stored provenance carries the engine report's seconds/device too
  // (#457), so a reload shows the same rows as a live run — minus rows the
  // engine never reported. DOM-built: provenance is file data, never
  // innerHTML (spec § 10.5).
  function renderTranscriptionInfo(provenance, language) {
    const container = document.getElementById('transcription-info');
    if (container === null) return;
    const rows = [];
    if (provenance && provenance.engine) rows.push(['Service', String(provenance.engine)]);
    if (provenance && provenance.model) rows.push(['Model', String(provenance.model)]);
    if (language) rows.push(['Language', String(language)]);
    if (provenance && provenance.device) rows.push(['Processing', String(provenance.device)]);
    if (provenance && typeof provenance.seconds === 'number' && Number.isFinite(provenance.seconds)) {
      // same shape as editor-core's live setTranscriptionInfo formatting
      const minutes = Math.floor(provenance.seconds / 60);
      const seconds = Math.round(provenance.seconds % 60);
      rows.push(['Time taken', minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`]);
    }
    // the same arithmetic as the live row, from the audio length and rate
    // recorded at transcription
    if (provenance && typeof window.formatEstimatedCost === 'function') {
      const cost = window.formatEstimatedCost(provenance.audioSeconds, provenance.rateUsdPerMinute);
      if (cost !== null) rows.push(['Estimated cost', cost]);
    }
    // the stretches whose timing the engine got wrong, as the live row named them
    if (provenance && typeof window.formatUnreliableTiming === 'function') {
      const timing = window.formatUnreliableTiming(provenance.unreliableTiming);
      if (timing !== null) rows.push(['Timing', timing]);
    }
    if (provenance && provenance.transcribedAt) {
      const at = new Date(provenance.transcribedAt);
      if (!Number.isNaN(at.getTime())) rows.push(['Transcribed', at.toLocaleString()]);
    }
    container.textContent = '';
    if (rows.length === 0) {
      const p = document.createElement('p');
      p.textContent = 'No transcription details recorded for this project.';
      container.appendChild(p);
      return;
    }
    rows.forEach(([label, value]) => {
      const p = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = label + ':';
      p.appendChild(strong);
      p.appendChild(document.createTextNode(' ' + value));
      container.appendChild(p);
    });
  }

  // Replay a loaded project into the editor. Mirrors what the legacy
  // renderTranscript() does for Recents, but builds the DOM safely from JSON.
  /* --------------------------------------------------------------------------
   * Session resume (#587): switching back to a project restores your place —
   * the scroll position and the paused playhead. In-memory only: a reload
   * starts clean, and durable resume is a separate decision (it would touch
   * the library format). The caret is deliberately NOT restored: it is input
   * routing, not context — restoring it restores focus, and a focused
   * transcript captures the next keystroke. (Document editors, Google Docs
   * included, restore nothing; this is already more restorative than that.)
   *
   * Scroll anchors to the first visible word's data-m rather than a pixel
   * offset — pixels break when the viewport, the font, or the text changes.
   * ------------------------------------------------------------------------ */
  const resumePositions = new Map(); // project id → { wordM, playhead }

  function scrollContainerEl() {
    // the holder scrolls on every band; the transcript itself never does
    return document.querySelector('.transcript-holder');
  }

  function captureResumePosition() {
    if (session.projectId === null) return;
    const holder = scrollContainerEl();
    const player = document.getElementById('hyperplayer');
    let wordM = null;
    if (holder !== null) {
      const holderTop = holder.getBoundingClientRect().top;
      const words = document.querySelectorAll('#hypertranscript span[data-m]:not(.speaker)');
      for (const span of words) {
        if (span.getBoundingClientRect().bottom >= holderTop) {
          wordM = span.getAttribute('data-m');
          break;
        }
      }
    }
    resumePositions.set(session.projectId, {
      wordM,
      playhead: player !== null && Number.isFinite(player.currentTime) ? player.currentTime : 0,
    });
  }

  function restoreResumePosition(id) {
    const pos = resumePositions.get(id);
    const holder = scrollContainerEl();
    if (holder !== null) {
      if (pos && pos.wordM !== null) {
        const span = document.querySelector(
          '#hypertranscript span[data-m="' + CSS.escape(pos.wordM) + '"]');
        if (span !== null) {
          span.scrollIntoView({ block: 'start' });
        } else {
          holder.scrollTop = 0; // the anchor word was edited away — the top
        }
      } else {
        // unknown project (or nothing captured): its beginning, not the
        // previous project's offset — replaceChildren keeps scrollTop, which
        // was the leak this feature grew out of
        holder.scrollTop = 0;
      }
    }
    const player = document.getElementById('hyperplayer');
    if (player === null || !pos || !(pos.playhead > 0)) return;
    // the new media's metadata may not be in yet; the seek waits for it, and
    // playback stays PAUSED — restoring your place is not resuming playback
    const seek = () => { try { player.currentTime = pos.playhead; } catch (e) { /* not seekable */ } };
    if (player.readyState >= 1) seek();
    else player.addEventListener('loadedmetadata', seek, { once: true });
  }

  function apply(loaded) {
    suppressCapture = true;
    try {
      // Loading always lands in transcript mode; leave caption mode first.
      if (typeof captionMode !== 'undefined' && captionMode === true) {
        const backBtn = document.querySelector('#transcript-editor-btn');
        if (backBtn !== null) backBtn.click();
      }

      const article = loaded.recovered
        ? sanitizeTranscriptHtml(loaded.htmlText)
        : buildTranscriptDomFromJson(loaded.project.transcript);
      const transcriptEl = document.querySelector('#hypertranscript');
      transcriptEl.replaceChildren(article);
      // If the transcript was being edited at switch time, the HOST keeps
      // focus across the content swap and the selection collapses to host
      // offset 0 — a stray caret rendered on a phantom line above the first
      // paragraph. Opening a project is not an edit: drop focus, and clear
      // the stale host-anchored selection too or a later programmatic focus
      // resurrects the caret at the same phantom spot. The caret appears
      // where the user next clicks.
      if (document.activeElement === transcriptEl) transcriptEl.blur();
      const staleSel = window.getSelection();
      if (staleSel !== null && staleSel.anchorNode !== null
          && (staleSel.anchorNode === transcriptEl || transcriptEl.contains(staleSel.anchorNode))) {
        staleSel.removeAllRanges();
      }

      // Media: original file via an object URL; a "link" descriptor plays the
      // remote URL directly (degraded is declared by the caller's messaging).
      const player = document.querySelector('#hyperplayer');
      // A project opens paused (#868). Play pressed on an empty player leaves
      // it waiting for media, and a new source does not stop a player that
      // had none, so the next project's media would start by itself, and its
      // transcript, set up after the play event, would never highlight.
      player.pause();
      if (loaded.mediaFile) {
        player.src = URL.createObjectURL(loaded.mediaFile);
      } else if (!loaded.recovered && loaded.project.media.kind === 'link' && loaded.project.media.url) {
        player.src = loaded.project.media.url;
      } else if (!loaded.recovered && (loaded.project.media.kind === 'original' || loaded.project.media.kind === 'none')) {
        // its own media is missing (#738), or it has none (#677): nothing,
        // rather than the previous project's media left playing under this
        // transcript. Left on the player, that media was also what the next
        // save recorded as this project's, as a link, so a text-only project
        // quietly adopted whatever had been playing before it was opened.
        player.removeAttribute('src');
        player.load();
      }

      // Captions through the one door: fresh track AND a paint flush (#356/#287).
      // Opening a project — Recents included — reuses the paused <video>, so the
      // previous document's cue pixels linger without the flush. This path had
      // the teardown but not the flush, which is how the bug came back on the
      // Recents route after the transcribe route was fixed.
      const captionsSrc = loaded.captionsVtt
        ? 'data:text/vtt,' + encodeURIComponent(loaded.captionsVtt)
        : '';
      const track = applyCaptionTrack(captionsSrc, {
        kind: loaded.captionsVtt ? 'captions' : 'subtitles',
        // no VTT: leave the fresh track disabled exactly as before and let the
        // regenerate event below build the captions (it flushes too)
        mode: loaded.captionsVtt ? 'showing' : 'disabled',
      });
      const options = loaded.recovered ? null : loaded.project.options;
      if (typeof updateCaptionsFromTranscript !== 'undefined') {
        updateCaptionsFromTranscript = options && options.captions
          ? options.captions.updateFromTranscript !== false : true;
      }
      if (loaded.captionsVtt && track !== null) {
        // both caption links, through the one writer (editor-core): this used
        // to set the WebVTT link alone, leaving a restored project with an
        // empty .srt download
        if (typeof window.setCaptionDownloadLinks === 'function') {
          window.setCaptionDownloadLinks(loaded.captionsVtt);
        }
        if (typeof populateCaptionEditorFromVtt === 'function') {
          if (typeof captionCache !== 'undefined') captionCache = null;
          // the speakers this project recorded for its cues (#536); a list
          // that does not match the cue count is dropped there, not here
          const speakers = options && options.captions && Array.isArray(options.captions.speakers)
            ? options.captions.speakers : null;
          populateCaptionEditorFromVtt(loaded.captionsVtt, speakers);
        }
      } else {
        document.dispatchEvent(new CustomEvent('hyperaudioGenerateCaptionsFromTranscript'));
      }

      if (options !== null) {
        if (typeof window.applyGapRemovalSettings === 'function' && options.gapRemoval) {
          window.applyGapRemovalSettings(options.gapRemoval);
        }
        const view = options.view || {};
        const speakersToggle = document.querySelector('#show-speakers');
        // applied even when the toggle is already right: the names were
        // just drawn, and with Speakers off they must be hidden (#883)
        if (speakersToggle !== null && typeof view.showSpeakers === 'boolean') {
          speakersToggle.checked = view.showSpeakers;
          speakersToggle.dispatchEvent(new Event('change'));
        }
        const timecodesToggle = document.querySelector('#show-timecodes');
        if (timecodesToggle !== null && typeof view.showTimecodes === 'boolean'
            && timecodesToggle.checked !== view.showTimecodes) {
          timecodesToggle.checked = view.showTimecodes;
          timecodesToggle.dispatchEvent(new Event('change'));
        }
      }

      // Texts (clean data — textContent, never innerHTML on file data).
      const texts = loaded.recovered ? null : loaded.project.texts;
      const summaryEl = document.getElementById('summary');
      const topicsEl = document.getElementById('topics');
      if (summaryEl !== null) summaryEl.textContent = texts !== null ? (texts.summary || '') : '';
      if (topicsEl !== null) topicsEl.textContent = texts !== null ? (texts.topics || []).join(', ') : '';
      session.title = (texts !== null && texts.title) ? texts.title : '';
      const titleField = document.querySelector('#project-title');
      if (titleField !== null) titleField.value = session.title;
      renderTranscriptionInfo(loaded.recovered ? null : loaded.project.provenance,
        texts !== null ? (texts.language || '') : '');

      const cleaned = transcriptEl.innerHTML.replace(/ class=".*?"/g, '');
      const htmlLink = document.querySelector('#download-html');
      if (htmlLink !== null) htmlLink.setAttribute('href', 'data:text/html,' + encodeURIComponent(cleaned));

      // Re-init playback/highlighting on the fresh transcript, same as the
      // legacy loaders do.
      hyperaudio();
      document.dispatchEvent(new CustomEvent('hyperaudioTranscriptLoaded'));
    } finally {
      suppressCapture = false;
    }
  }

  /* ==========================================================================
   * Project lifecycle: new project capture, autosave, save/open
   * ======================================================================== */

  // Gather the live document and write it as ONE state file (draft.json or
  // saved.json). One atomic-enough artifact (#448): json + html + captions in
  // a single file, so a crash can never leave a mixed-generation multi-file
  // state. Absent captions are an explicit null — unambiguous. The origin and
  // media stay as separate immutable files. gather() and the projectId
  // capture are synchronous, so the write is of ONE document to ITS OWN
  // directory even if a switch lands mid-write.
  // A draft is only written while the document differs from its last save.
  // Back on the save — a view switch flipped and flipped back, a typed
  // character deleted again — there is nothing to keep: any draft is
  // retired and null comes back, so the caller can take the dot off.
  async function writeStateFile(projectId, filename) {
    // Every component is read and the payload serialised BEFORE the first
    // await (#654). The captions used to be read after the directory lookup,
    // so an edit landing during that await paired the earlier transcript with
    // the later captions in one file — and gather() carries the per-cue
    // speakers (#536), which then disagreed with the cues beside them.
    // Writing one atomic file does not make separately timed reads one
    // snapshot; reading them in one tick does. An edit that arrives during
    // the storage wait is retained as newer work by the edit-generation
    // check and the queued follow-up write; this file holds one revision.
    const state = gather();
    const vtt = getCaptionsVtt();
    const json = serializeProjectJson(buildProjectJson(state));
    const payload = JSON.stringify({
      json,
      html: state.html,
      captionsVtt: vtt !== '' ? vtt : null,
    });
    if (filename === DRAFT_FILE && savedSignature !== null && signatureOfParts(json, vtt) === savedSignature) {
      await deleteProjectEntry(projectId, DRAFT_FILE);
      return null;
    }
    const dir = await getProjectDir(projectId, true);
    await writeFileTo(dir, filename, payload);
    // Every commit funnels through here (save, project birth, open-seeding),
    // so this is the one place the clean-state signature is captured — from
    // the parts actually written, not a re-gather that later edits could skew.
    if (filename === SAVED_FILE) savedSignature = signatureOfParts(json, vtt);
    return state;
  }

  // The transcript area is showing a MESSAGE, not a document (#628): a
  // transcription loader, or an engine's error card, painted there by
  // showTranscriptNotice. What is on screen then belongs to no project, so no
  // state write may capture it. Without this, pressing Save after a failed
  // transcription wrote the card — with zero words — straight over the open
  // project's transcript, and an autosave did the same on the next keystroke
  // anywhere in the project.
  function transcriptIsNotice() {
    const t = document.getElementById('hypertranscript');
    return t !== null && t.querySelector('[data-transcript-notice]') !== null;
  }

  // Resolves to what happened (#659): 'persisted', 'clean' (the document is
  // its save again — any draft retired), 'skipped' (nothing to
  // write, or this tab may not), or 'failed'. A failure used to be swallowed
  // into silence: the pending flag was cleared, the flush resolved, and a
  // project switch went ahead and replaced the document — the newest edit
  // gone, its recovery copy never written. On failure the pending state is
  // kept, so a retry can still land it, and callers that leave the document
  // can ask first.
  async function writeDraftNow() {
    if (!opfsAvailable || !session.active || !hasProjectLock || session.projectId === null) return 'skipped';
    if (transcriptIsNotice()) return 'skipped';
    autosavePending = false;
    const projectId = session.projectId;
    const editAtGather = editGeneration;
    try {
      const state = await writeStateFile(projectId, DRAFT_FILE);
      if (state === null) {
        // the document is its save again: the dot comes off, unless an edit
        // landed while this was being checked
        await updateLibrary((lib) => {
          const entry = lib.projects.find((p) => p.id === projectId);
          if (entry !== undefined) entry.lastDraftAt = 0;
        });
        if (session.projectId === projectId && editGeneration === editAtGather) {
          sessionEdited = false;
          updateSaveIndicator();
        }
        return 'clean';
      }
      await touchLibraryEntry(projectId, state, { draft: true });
      return 'persisted';
    } catch (e) {
      console.warn('hyperaudio-save: draft autosave failed', e);
      if (session.projectId === projectId) autosavePending = true;   // still owed
      return 'failed';
    }
  }

  function writeDraft() {
    if (snapshotQueued) return snapshotChain;
    snapshotQueued = true;
    snapshotChain = snapshotChain.then(() => {
      snapshotQueued = false;
      return writeDraftNow();
    });
    return snapshotChain;
  }

  // Whether the medium has a picture is known only once metadata is in, which
  // for a remote recording is often after the birth committed the entry — so
  // the entry says "unknown" and the project draws as audio until the next
  // save, which an untouched project never makes. Record it as soon as the
  // player knows, for the project that owns the medium: not while a
  // transcription has the screen, when the session still points at the
  // project the user was on.
  function recordMediaHasVideo() {
    const player = document.getElementById('hyperplayer');
    if (player === null || player.readyState < 1) return;
    if (!opfsAvailable || !session.active || session.projectId === null) return;
    const t = document.getElementById('hypertranscript');
    if ((t !== null && t.getAttribute('aria-busy') === 'true') || pendingTranscription !== null) return;
    const id = session.projectId;
    const hasVideo = player.videoWidth > 0;
    // Read before writing: updateLibrary writes and notifies unconditionally,
    // and this runs on the notification — an unconditional write here was a
    // loop that fired thousands of library changes a second.
    readLibrary().then((lib) => {
      const entry = lib.projects.find((p) => p.id === id);
      if (entry === undefined || !entry.media || entry.media.hasVideo === hasVideo) return null;
      return updateLibrary((fresh) => {
        const e = fresh.projects.find((p) => p.id === id);
        if (e !== undefined && e.media) e.media.hasVideo = hasVideo;
      });
    }).catch(() => { /* best-effort */ });
  }
  document.addEventListener('DOMContentLoaded', () => {
    const player = document.getElementById('hyperplayer');
    if (player !== null) player.addEventListener('loadedmetadata', recordMediaHasVideo);
  });
  // the birth commits its entry before this can have run: ask again when it lands
  document.addEventListener('hyperaudioLibraryChanged', () => { setTimeout(recordMediaHasVideo, 0); });

  // Every state write refreshes the project's index entry — name (the title
  // Save uses), order timestamp, the dirty timestamps, media meta and the
  // hover-preview texts, so the panel renders from the index alone.
  async function touchLibraryEntry(id, state, stamps) {
    const now = Date.now();
    await updateLibrary((lib) => {
      let entry = lib.projects.find((p) => p.id === id);
      const isNew = entry === undefined;
      if (entry === undefined) {
        entry = {
          id,
          starred: false,
          createdAt: Date.parse(state.created) || now,
          lastDraftAt: 0,
          lastSavedAt: 0,
          // a project being written IS the current one — except one added to
          // Recents without being opened (#693), which must not become what a
          // reload lands on
          lastActiveAt: stamps && stamps.active === false ? 0 : now,
        };
        lib.projects.push(entry);
      }
      entry.name = state.texts.title;
      // A birth that says when it was last edited is placed by that (#698),
      // never later than now, so a file with a wrong clock cannot pin itself
      // to the top; every write after it is an edit, and stamps now.
      const editedAt = stamps && Number.isFinite(stamps.editedAt) && stamps.editedAt > 0
        ? Math.min(stamps.editedAt, now) : null;
      entry.modifiedAt = isNew && editedAt !== null ? editedAt : now;
      if (stamps && stamps.draft === true) entry.lastDraftAt = now;
      if (stamps && stamps.saved === true) {
        entry.lastSavedAt = now;
        entry.lastDraftAt = 0; // the draft died with the save
      }
      entry.media = {
        kind: state.media.kind,
        filename: state.media.filename || '',
        durationSeconds: state.media.durationSeconds || 0,
        // Whether the medium has a picture, so a link project can be drawn
        // as video rather than as a soundwave, and its URL, so the poster
        // pipeline can try a capture from it where the server allows one.
        // Unknown (metadata not yet in) is left unknown; gather() runs on
        // every save, so the next one settles it.
        hasVideo: state.media.hasVideo === true ? true : (state.media.hasVideo === false ? false : null),
        url: state.media.kind === 'link' ? (state.media.url || '') : '',
      };
      // The document's own timeline (last word's end): the glance duration
      // for projects with no media — text-only imports, the benchmark —
      // whose media.durationSeconds is honestly 0.
      const words = (state.transcript && state.transcript.words) || [];
      entry.docDurationSeconds = words.length ? words[words.length - 1].end : 0;
      entry.summary = state.texts.summary || '';
      entry.topics = state.texts.topics || [];
    });
  }

  // Every project birth — transcription, import, opened file, delete-undo
  // re-home — commits its initial state as saved.json and starts CLEAN: v0
  // is the material the project was born from (the immutable origin already
  // preserves the as-transcribed baseline at the format level). The dirty
  // dot means "edited since the last committed state", never "you haven't
  // performed a first Save".
  // editedAt: when the project was last edited, for a birth that carries one
  // (an opened file, #698); otherwise the entry is stamped now
  function commitInitialState(id, editedAt) {
    snapshotChain = snapshotChain.then(async () => {
      try {
        const state = await writeStateFile(id, SAVED_FILE);
        await touchLibraryEntry(id, state, { saved: true, editedAt });
      } catch (e) {
        console.warn('hyperaudio-save: committing the new project failed', e);
      }
    });
    return snapshotChain;
  }

  // Land the outgoing project's pending draft in its own directory before the
  // editor DOM changes hands (#456: switching loses nothing — the draft keeps
  // the edits, the dirty state stays honest). Await-ing the chain also lets
  // an in-flight write finish — its state was gathered before the call, so it
  // is still the outgoing document's.
  // Resolves to the write's outcome, 'skipped' when nothing was pending.
  async function flushPendingDraft() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    if (autosavePending) {
      return await writeDraft();
    }
    await snapshotChain;
    return 'skipped';
  }

  // Before leaving a document: flush its draft, and if that FAILED, ask
  // rather than walk away from the newest edit (#659). true means go ahead.
  async function flushOrConfirmLeaving() {
    const outcome = await flushPendingDraft();
    if (outcome !== 'failed') return true;
    const leave = await projectDialog(
      'Your latest changes could not be saved as a draft, so leaving now would lose them. Stay to try again, or leave anyway.',
      { title: 'Draft not saved', warning: true, danger: true, confirmLabel: 'Leave anyway', cancelLabel: 'Stay' });
    return leave === true;
  }

  // Manual Save (⌘S / the navbar button), Glider-matched: commit the live
  // document to saved.json SILENTLY — never a download — and retire the
  // draft. A future format revision records each manual save as a version.
  // In the native wrapper the bridge receives the built container instead
  // (#449: one save path for web and native); without OPFS the explicit
  // export download is the only durable copy, so Save falls back to it.
  function flushTranscriptMaintenanceBarrier(origin) {
    if (typeof window.hyperaudioFlushTranscriptMaintenance !== 'function') return;
    const state = typeof window.hyperaudioInspectTranscriptMaintenance === 'function'
      ? window.hyperaudioInspectTranscriptMaintenance() : null;
    if (state && !state.pendingGlobal && !state.local.dirty
        && !state.reconciliation.dirty) return;
    window.hyperaudioFlushTranscriptMaintenance(origin, {
      force: true,
      global: true,
    });
  }

  async function saveProject() {
    if (saveInFlight) return false;
    saveInFlight = true;
    try {
      flushTranscriptMaintenanceBarrier('sanitise-save');
      // With a bridge registered AND OPFS available, the bridge COMPOSES with
      // the silent commit instead of replacing it: the commit runs below and
      // the finished container is additionally handed to the bridge at the
      // end. The bridge-only short-circuit remains for OPFS-less contexts,
      // where the handed-over container IS the save. (#449 predates the
      // project library; as shipped, registering the bridge silently
      // disabled the library's own saved.json/draft semantics.)
      const bridge = window.hyperaudioProjectBridge;
      if (bridge && typeof bridge.save === 'function' && !opfsAvailable) {
        return await exportProject({ asSave: true }); // the bridge intercepts the built container
      }
      if (!opfsAvailable) {
        return await exportProject({ asSave: true }); // no OPFS: the download IS the save
      }
      if (!session.active || session.projectId === null) {
        await projectAlert('There is no project to save yet — transcribe or import something first.');
        return false;
      }
      // Saving what a message left on screen would replace the project's
      // transcript with the message (#628). Refuse, and say how to get back.
      if (transcriptIsNotice()) {
        await projectAlert('Nothing was saved: the transcript area is showing a message, not a transcript. Open the project again from Recents to get it back.');
        return false;
      }
      // Only the holder of the project's lock may commit to its working copy
      // (#652). Autosave already refused without it; Save did not, and a
      // second tab's ⌘S overwrote the owner's saved state, deleted its draft
      // and marked the shared index clean — with no race needed. Nothing
      // below this line runs without ownership: no draft retirement, no index
      // update, no dirty-state change, no bridge write-through.
      if (!hasProjectLock) {
        await projectAlert('This project is being edited in another tab, so it was not saved here. Close the other tab to take it over.');
        return false;
      }
      const identityAtStart = identityGeneration;
      const editAtGather = editGeneration;
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
      autosavePending = false;
      const projectId = session.projectId;
      // ride the state-write chain so a draft write can't interleave and
      // resurrect the draft after the save deletes it
      let ok = false;
      snapshotChain = snapshotChain.then(async () => {
        try {
          const state = await writeStateFile(projectId, SAVED_FILE);
          // strictly (#659): a draft that could not be removed would be
          // preferred on the next restore over the state just written, while
          // the index said saved and clean. A missing draft is fine; any
          // other failure is a failed save, reported as one.
          await deleteProjectEntryStrict(projectId, DRAFT_FILE);
          await touchLibraryEntry(projectId, state, { saved: true });
          ok = true;
        } catch (e) {
          console.warn('hyperaudio-save: save failed', e);
        }
      });
      await snapshotChain;
      if (!ok) {
        await projectAlert('Saving the project failed. Your work is still in the editor and the autosaved draft.');
        return false;
      }
      // Mark clean only if this save still belongs to the current document
      // AND no edit landed while it was being written (#448).
      if (identityGeneration === identityAtStart && editGeneration === editAtGather) {
        sessionEdited = false;
        updateSaveIndicator();
      }
      // The commit succeeded — now also hand the finished container to the
      // bridge (see the note above). Failures here are the bridge's to
      // report; the commit already stands.
      if (bridge && typeof bridge.save === 'function') {
        try {
          await exportProject({ asSave: true });
        } catch (e) {
          console.warn('hyperaudio-save: bridge save failed after commit', e);
        }
      }
      return true;
    } finally {
      saveInFlight = false;
    }
  }

  function scheduleAutosave() {
    if (!session.active || suppressCapture) return;
    sessionEdited = true;
    editGeneration += 1;
    updateSaveIndicator();
    if (!opfsAvailable) return;
    autosavePending = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(writeDraft, 1500);
  }

  async function writeMediaOnce() {
    if (!opfsAvailable || session.mediaFile === null || !hasProjectLock || session.projectId === null) return;
    // never a File that is not this medium's: URL-mode keeps the URL
    {
      const player = document.querySelector('#hyperplayer');
      const src = player !== null ? player.src : '';
      if (isLinkUrl(src) && session.mediaFileFromUrl !== src) return;
    }
    // Stored under the name the project records (sanitizeMediaFilename), so
    // the one it is looked up by is the one it was written under.
    const name = sanitizeMediaFilename(session.mediaFile.name);
    const file = session.mediaFile;
    const projectId = session.projectId;
    mediaWritesInFlight.add(projectId);
    try {
      const mediaDir = await pruneMediaExcept(session.projectId, name);
      if (mediaDir !== null) {
        await writeFileTo(mediaDir, name, file);
        // a write that ended short (a full disk can end one without an
        // error reaching here) is a failed write, said as one
        const written = (await (await mediaDir.getFileHandle(name)).getFile()).size;
        if (written !== file.size) throw new Error(`media write incomplete: ${written} of ${file.size} bytes`);
      }
    } catch (e) {
      console.warn('hyperaudio-save: media write failed', e);
      // Said, not only logged (#738): the project is saved without its media,
      // and on the next visit it would ask for the file with no idea why.
      const quota = e && (e.name === 'QuotaExceededError' || /quota|space/i.test(String(e.message)));
      projectAlert('The media file "' + file.name + '" could not be saved with this project'
        + (quota ? ', as there is not enough free space on this computer.' : '.')
        + '\n\nThe transcript and captions are saved. Keep the media file: when you open the project again you will be asked to choose it.');
    } finally {
      mediaWritesInFlight.delete(projectId);
    }
  }
  // Projects whose media is being copied into storage right now: a large
  // video takes a while, and opening the project meanwhile finds an empty
  // file. That is not missing media, and must not be offered as such.
  const mediaWritesInFlight = new Set();

  // The current session's origin as held in memory, written to the project
  // dir — used when a project is born and when a deleted-but-on-screen
  // document is restored as a new entry (#456).
  async function writeOriginToProjectDir() {
    if (!opfsAvailable || !hasProjectLock || session.projectId === null || session.originalJson === null) return;
    try {
      const dir = await getProjectDir(session.projectId, true);
      await writeFileTo(dir, ENTRY.original, session.originalJson);
    } catch (e) {
      console.warn('hyperaudio-save: origin write failed', e);
    }
  }

  // The origin (spec § 5): written once when a project is born from a
  // transcription/import, immutable afterwards, never with struck flags.
  function originJsonOf(transcript) {
    const clean = {
      words: (transcript.words || []).map((w) => {
        const word = { start: w.start, end: w.end, text: w.text };
        if (w.space === false) word.space = false;
        return word;
      }),
      // the origin is a written file too, so it carries the invariant (#492) —
      // this defaulted to [], one of the places paragraph-less JSON came from
      paragraphs: (paragraphNormalizer !== null
        ? paragraphNormalizer(transcript).paragraphs
        : transcript.paragraphs || []),
    };
    return JSON.stringify(clean, null, 2);
  }
  async function writeOriginOnce(transcript) {
    session.hasOriginal = true;
    session.originalJson = originJsonOf(transcript);
    await writeOriginToProjectDir();
  }

  // A NEW project begins whenever a transcription or import lands a fresh
  // transcript (they all fire hyperaudioInit). It gets its own id, directory
  // and lock (#456) — the previous project stays in the library untouched.
  // No flush of the outgoing project here: by the time hyperaudioInit fires
  // the editor DOM already holds the NEW transcript, so a late gather would
  // write the wrong document into the old directory. Any autosave already
  // in flight gathered before the swap and lands correctly.
  async function onNewTranscript() {
    if (suppressCapture) return;
    const transcriptEl = document.querySelector('#hypertranscript');
    if (transcriptEl === null || transcriptEl.querySelector('span[data-m]') === null) return;
    // Raised synchronously inside the hyperaudioInit dispatch — i.e. BEFORE
    // the engine's follow-up caption event fires — and lowered once the birth
    // commit completes. User edits during the window still mark dirty through
    // the input/click listeners; only the app's own caption pass is exempt.
    birthInProgress = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    autosavePending = false;
    // Retranscribe (#677): the result replaces the project it was started
    // from, which is the one the session still points at (or none, when the
    // user watched the loader from its Recents row). The project keeps its
    // id, title, creation date and envelope, and gets a new origin, a new
    // saved state and the engine's provenance. Its media stays as it is.
    const replaces = birthReplaces;
    birthReplaces = null;
    const replacing = replaces !== null && opfsAvailable
      && (session.projectId === replaces || session.projectId === null);
    // The lock on the project being replaced is kept: released and asked for
    // again at once, the browser still held it, the session went read-only,
    // and the promotion that followed re-read the project from disk, over
    // the result. A fresh project releases the outgoing one's lock as before.
    if (!replacing) releaseProjectLock();
    session.active = true;
    if (replacing) {
      session.projectId = replaces;
    } else {
      session.projectId = opfsAvailable ? newProjectId() : null;
      session.created = nowIso();
    }
    session.hasOriginal = false;
    session.mediaFileFromUrl = null;
    // A birth with NO source in the player is a text-only document (a JSON/SRT
    // import, the benchmark's synthetic transcript) — a File captured for a
    // PREVIOUS project must not survive into it, or the new project's media
    // claims someone else's file. Engines always have a src (blob: or URL) set
    // before they dispatch hyperaudioInit, so this never touches their births.
    {
      const player = document.querySelector('#hyperplayer');
      if (player === null || !player.getAttribute('src')) session.mediaFile = null;
      // A URL on the player is URL-mode: a File captured for a PREVIOUS
      // project is stale and the URL wins (the rule currentMediaDescriptor
      // already applies). It used to survive here and be WRITTEN as this
      // project's media — a copy of the last recording in a project that
      // plays from a link — and the poster pipeline then captured that file,
      // so the new project wore the previous recording's picture, in the
      // player and in Recents alike. The one exception stays: a file fetched
      // from this very URL is this project's media.
      else if (isLinkUrl(player.src) && session.mediaFileFromUrl !== player.src) {
        session.mediaFile = null;
        session.mediaFileFromUrl = null;
      }
    }
    session.pendingReconcile = null;
    if (!replacing) {
      session.title = '';
      session.envelope = null; // a fresh document has no envelope to preserve
    }
    // With OPFS the birth is committed below and the project starts CLEAN;
    // without it nothing persists, so the session stays marked edited and
    // the quit guard keeps protecting the on-screen work.
    sessionEdited = session.projectId === null;
    identityGeneration += 1; // new document
    updateSaveIndicator();
    // Provenance is only this project's if the engine reported it moments ago
    // (imports fire hyperaudioInit without any setTranscriptionInfo call —
    // a previous transcription's provenance must not leak into them).
    if (Date.now() - session.provenanceAt > 120000) {
      session.provenance = null;
      session.language = '';
      // an import with no engine run: the modal must not keep showing a
      // previous project's transcription details
      renderTranscriptionInfo(null, '');
    }
    signalDocumentIdentity('transcription-or-import');
    try {
      if (opfsAvailable && session.projectId !== null) {
        // a fresh id is always granted; a replaced project's lock is already
        // held, unless the loader was watched from its row, which let it go
        if (!replacing || !hasProjectLock) await acquireProjectLock(session.projectId);
        await writeOriginOnce(getEditorTranscriptJson());
        await resolveMediaFile();
        // a replaced project's media is already in its directory: writing it
        // again would copy the whole file back into storage for nothing
        if (!replacing) await writeMediaOnce();
        // a draft of the transcript being replaced must not outlive it
        if (replacing) await deleteProjectEntry(session.projectId, DRAFT_FILE);
        await commitInitialState(session.projectId); // v0: as transcribed/imported
        updateSaveIndicator();
      }
    } finally {
      birthInProgress = false;
    }
  }

  // Opportunistic embed (§ 7.2): try to download the remote media so the save
  // is self-contained. Whether this works is the server's call (CORS).
  async function fetchRemoteMediaFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const blob = await response.blob();
    let name = '';
    try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch (e) { /* fallback below */ }
    if (name === '' || name.indexOf('.') === -1) {
      const ext = ((blob.type || '').split('/')[1] || 'bin').split(';')[0];
      name = (name || 'media') + '.' + ext;
    }
    return new File([blob], name, { type: blob.type || '' });
  }

  /* --------------------------------------------------------------------------
   * Designed dialogs — the app's daisyUI modal instead of native
   * alert()/confirm(): styled like the rest of the UI, non-blocking, keyboard
   * accessible (Enter/primary focused, Escape cancels). One shared element;
   * paragraphs split on blank lines. projectConfirm resolves true/false;
   * projectAlert resolves when dismissed.
   * ------------------------------------------------------------------------ */
  let dialogEl = null;
  function ensureDialog() {
    if (dialogEl !== null) return dialogEl;
    dialogEl = document.createElement('div');
    dialogEl.id = 'project-dialog';
    dialogEl.className = 'modal';
    dialogEl.setAttribute('role', 'dialog');
    dialogEl.setAttribute('aria-modal', 'true');
    dialogEl.innerHTML = '<div class="modal-box" style="position:relative">'
      + '<button type="button" id="project-dialog-close" class="btn btn-sm btn-circle absolute right-2 top-2" aria-label="Close">✕</button>'
      + '<div id="project-dialog-title" class="project-dialog-title" style="display:none"><span aria-hidden="true">⚠</span> <span id="project-dialog-title-text"></span></div>'
      + '<div id="project-dialog-message" style="line-height:1.6; margin-top:22px; padding-right:30px"></div>'
      + '<div class="modal-action">'
      + '<button type="button" id="project-dialog-cancel" class="btn btn-ghost">Cancel</button>'
      + '<button type="button" id="project-dialog-extra" class="btn btn-primary" style="display:none"></button>'
      + '<button type="button" id="project-dialog-confirm" class="btn btn-primary">OK</button>'
      + '</div></div>';
    document.body.appendChild(dialogEl);
    return dialogEl;
  }
  function projectDialog(message, opts) {
    opts = opts || {};
    const el = ensureDialog();
    // The warning dress (#506): amber left border + tinted title band,
    // reserved for state-divergence warnings — bold enough to register,
    // on the same modal chassis as everything else.
    const box = el.querySelector('.modal-box');
    box.classList.toggle('modal-warning', opts.warning === true);
    const title = el.querySelector('#project-dialog-title');
    title.style.display = opts.title ? '' : 'none';
    el.querySelector('#project-dialog-title-text').textContent = opts.title || '';
    const msg = el.querySelector('#project-dialog-message');
    msg.style.marginTop = opts.title ? '0' : '22px';
    msg.textContent = '';
    // Text, in paragraphs, or a node the caller built (#794: the strike-out
    // hint puts the toolbar button's own icon in its sentence). A node, not
    // markup, so no caller can put a string straight into the page.
    if (message instanceof Node) {
      msg.appendChild(message);
    } else {
      String(message).split('\n\n').forEach((para, i) => {
        const pEl = document.createElement('p');
        pEl.textContent = para;
        if (i > 0) pEl.style.marginTop = '12px';
        msg.appendChild(pEl);
      });
    }
    const confirmBtn = el.querySelector('#project-dialog-confirm');
    const cancelBtn = el.querySelector('#project-dialog-cancel');
    const extraBtn = el.querySelector('#project-dialog-extra');
    confirmBtn.textContent = opts.confirmLabel || 'OK';
    cancelBtn.textContent = opts.cancelLabel || 'Cancel';
    cancelBtn.style.display = opts.cancel === false ? 'none' : '';
    extraBtn.textContent = opts.extraLabel || '';
    extraBtn.style.display = opts.extraLabel ? '' : 'none';
    // Two-button rule for the destructive triads: the ✕ (and Escape) IS the
    // cancel, so the explicit Cancel button can be dropped via cancelButton:false.
    if (opts.cancelButton === false) cancelBtn.style.display = 'none';
    // Destructive confirmations (work dies): the confirm goes btn-error red —
    // matching the Recents armed-delete convention — and the SAFE button takes
    // the default focus, so Enter through a half-read dialog cannot destroy.
    confirmBtn.className = opts.danger === true ? 'btn btn-error' : 'btn btn-primary';
    el.classList.add('modal-open');
    return new Promise((resolve) => {
      const closeBtn = el.querySelector('#project-dialog-close');
      const done = (result) => {
        el.classList.remove('modal-open');
        confirmBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        extraBtn.removeEventListener('click', onExtra);
        closeBtn.removeEventListener('click', onClose);
        document.removeEventListener('keydown', onKey, true);
        resolve(result);
      };
      const onOk = () => done(true);
      const onCancel = () => done(false);
      const onExtra = () => done('extra');
      // Dismissing an OK-alert acknowledges it. dismissResult overrides for
      // dialogs where the cancel button is a lasting choice ("don't tell me
      // again") that a shrugged-off ✕/Escape must NOT silently make.
      const dismissed = () => done(opts.dismissResult !== undefined
        ? opts.dismissResult : opts.cancel === false);
      const onClose = () => dismissed();
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          dismissed();
        }
      };
      confirmBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      extraBtn.addEventListener('click', onExtra);
      closeBtn.addEventListener('click', onClose);
      document.addEventListener('keydown', onKey, true);
      // default focus: the safe-and-constructive extra (Save…) when present,
      // else Cancel for destructive dialogs, else the confirm
      (opts.extraLabel ? extraBtn : (opts.danger === true ? cancelBtn : confirmBtn)).focus();
    });
  }
  const projectAlert = (message) => projectDialog(message, { cancel: false });
  const projectConfirm = (message, confirmLabel, cancelLabel) =>
    projectDialog(message, { confirmLabel: confirmLabel, cancelLabel: cancelLabel });
  const projectConfirmDanger = (message, confirmLabel, cancelLabel) =>
    projectDialog(message, { confirmLabel: confirmLabel, cancelLabel: cancelLabel, danger: true });

  /*
   * Completely remove the existing caption <track> and insert a fresh, empty
   * one (relocated from the legacy storage module in #451; #356/#287 history:
   * a reused track kept the PREVIOUS media's cue painted across a swap).
   */
  function resetCaptionTrack(videoDomId = 'hyperplayer', vttId = 'hyperplayer-vtt') {
    const video = document.getElementById(videoDomId);
    if (video === null) {
      return null;
    }
    const old = document.getElementById(vttId);
    if (old !== null) {
      old.remove();
    }
    const track = document.createElement('track');
    track.id = vttId;
    track.label = 'preview';
    track.kind = 'subtitles';
    track.src = '';
    video.appendChild(track);
    return track;
  }
  // Part 2 of #356/#287, and the half that keeps getting lost. Replacing the
  // <track> drops the old cue DATA, but a PAUSED video does not re-composite its
  // native caption overlay, so the previous cue's PIXELS stay stranded on screen
  // — under the new captions, which is the "two sets of captions" report.
  //
  // Resetting the track and setting mode = 'showing' once is NOT enough: that is
  // exactly what the transcribe path already did when #356/#287 was still live,
  // and fcc323c had to add this explicit toggle on top of it. Only a deliberate
  // hidden -> showing transition, after the new src is in place, rebuilds the
  // overlay. Nothing to flush when the intended mode is 'hidden' (mp3/m4a).
  function flushCaptionPaint(videoDomId = 'hyperplayer') {
    const video = document.getElementById(videoDomId);
    const textTrack = video !== null && video.textTracks !== undefined
      ? video.textTracks[0] : undefined;
    if (textTrack === undefined) return;
    if (textTrack.mode === 'showing') {
      textTrack.mode = 'hidden';
      textTrack.mode = 'showing';
    }
  }

  // Part 4 of #356/#287 (#636), the one the import path fell through.
  //
  // A caption swap is written BEFORE the new media arrives — the VTT/SRT
  // import sets the track from its own FileReader while the media is still
  // loading from another — so the flush above runs against the OUTGOING
  // media. When the new media then loads, the picture is re-composited but
  // the native caption overlay is not: the previous document's cue stays
  // painted over the new video, unchanging, while the real captions come and
  // go above it. Reloading the page clears it, which is what a stale
  // compositing layer looks like from the outside.
  //
  // So the flush is repeated once each time the media actually changes.
  // flushCaptionPaint only acts on a track that is already 'showing', so this
  // cannot reveal captions meant to stay hidden (mp3/m4a), and a media change
  // is rare enough that a mode toggle costs nothing.
  function flushCaptionPaintOnMediaChange(videoDomId = 'hyperplayer') {
    const video = document.getElementById(videoDomId);
    if (video === null) return;
    let lastSrc = video.currentSrc || video.src || '';
    video.addEventListener('loadeddata', () => {
      const src = video.currentSrc || video.src || '';
      if (src === lastSrc) return;   // a seek or a re-decode, not a new document
      lastSrc = src;
      flushCaptionPaint(videoDomId);
    });
  }

  // THE one door for a caption swap that comes with a NEW document (#356/#287):
  // project open, Recents switch, SRT/VTT import, transcribe/regenerate. It does
  // both halves — fresh <track> element, then the paint flush — so no caller has
  // to remember either, which is how this bug kept coming back one path at a
  // time. Every new caption writer should call this rather than assigning
  // #hyperplayer-vtt.src directly.
  //
  // NOT for the live-edit sanitise path: that re-runs on every keystroke and must
  // neither swap the element nor churn the caption paint.
  function applyCaptionTrack(vttSrc, opts) {
    const settings = opts || {};
    const track = resetCaptionTrack();
    if (track === null) return null;
    const src = (typeof vttSrc === 'string' && vttSrc !== '') ? vttSrc : '';
    if (src !== '') track.src = src;
    if (settings.kind !== undefined) track.kind = settings.kind;
    if (settings.label !== undefined) track.label = settings.label;
    if (settings.srcLang !== undefined) track.srcLang = settings.srcLang;
    // A fresh <track> element starts 'disabled', so the intended mode has to be
    // set explicitly or the captions simply never appear.
    const video = document.getElementById('hyperplayer');
    const textTrack = video !== null && video.textTracks !== undefined
      ? video.textTracks[0] : undefined;
    const mode = settings.mode !== undefined ? settings.mode : 'showing';
    if (textTrack !== undefined) textTrack.mode = mode;
    flushCaptionPaint();
    guardAgainstLateCaptionWrite(video, track, src, mode);
    return track;
  }

  // Part 3 of #356/#287, and the one that survived the first two fixes.
  //
  // The vendored caption.js applies its VTT on 'loadedmetadata' when the media
  // has not loaded yet — and the listener closes over THAT document's captions.
  // Nothing cancels it when the document changes, so a caption pass run while
  // the intro (remote, slow) was still loading stays pending, and fires when the
  // NEXT media's metadata arrives: the previous document's captions land on top
  // of the one just opened.
  //
  // ONE armed listener with a mutable target (#515): the original armed a
  // fresh one-shot listener per call, which was fine for the open path but
  // stacks listeners if a per-keystroke route arms it while metadata stays
  // pending — the sanitise pass fires every second while typing. Each call
  // now just updates the target; the single listener re-asserts the LATEST
  // intended swap after any straggler (at the target, listeners run in
  // registration order, and this one is necessarily registered later than a
  // pending stale one). Only armed while metadata is pending — once loaded, a
  // stale listener has already fired, so there is nothing to outlast.
  //
  // The real fix belongs upstream (capture the media identity at registration
  // and bail if it changed); this is the local defence until that lands.
  let lateWriteTarget = null; // { track, src, mode }
  let lateWriteVideo = null;  // the element the armed listener is bound to

  function guardAgainstLateCaptionWrite(video, track, src, mode) {
    if (video === null) return;
    if (video.readyState >= 1 /* HAVE_METADATA */) { lateWriteTarget = null; return; }
    lateWriteTarget = { track, src, mode };
    if (lateWriteVideo === video) return; // armed already; target updated above
    lateWriteVideo = video;
    video.addEventListener('loadedmetadata', function reassert() {
      video.removeEventListener('loadedmetadata', reassert);
      lateWriteVideo = null;
      const target = lateWriteTarget;
      lateWriteTarget = null;
      if (target === null) return;
      // Still OUR swap? resetCaptionTrack replaces the element, so a later
      // applyCaptionTrack — a newer document — leaves a different one in place
      // and this re-assert must stand down. A straggler from caption.js writes
      // .src on the existing element, so identity still holds there, which is
      // exactly the case worth correcting.
      const current = document.getElementById('hyperplayer-vtt');
      if (current === null || current !== target.track) return;
      let changed = false;
      if (target.src !== '' && current.getAttribute('src') !== target.src) {
        current.src = target.src;
        changed = true;
      }
      const tt = video.textTracks !== undefined ? video.textTracks[0] : undefined;
      if (tt !== undefined && tt.mode !== target.mode) {
        tt.mode = target.mode;
        changed = true;
      }
      if (changed) flushCaptionPaint();
    });
  }

  // The transcribe/regenerate routes write the track in editor-core's
  // generateCaptionsFromTranscript, outside applyCaptionTrack — before #515
  // they survived a stale caption.js straggler only because caption.js also
  // defers ITS write and registration order happened to put the right one
  // last. This zero-argument form lets that funnel arm the same guard the
  // open/import paths use: it reads whatever was just written and defends it.
  function guardCurrentCaptionWrite() {
    const video = document.getElementById('hyperplayer');
    const track = document.getElementById('hyperplayer-vtt');
    if (video === null || track === null) return;
    const tt = video.textTracks !== undefined ? video.textTracks[0] : undefined;
    guardAgainstLateCaptionWrite(video, track, track.getAttribute('src') || '',
      tt !== undefined ? tt.mode : 'showing');
  }
  window.guardCurrentCaptionWrite = guardCurrentCaptionWrite;

  // the caption-regenerate path in editor-core reaches these by global name
  // (typeof-guarded), as it did when the legacy module defined resetCaptionTrack
  window.resetCaptionTrack = resetCaptionTrack;
  window.flushCaptionPaint = flushCaptionPaint;
  window.applyCaptionTrack = applyCaptionTrack;

  function triggerDownload(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // The navbar Save button's dirty dot mirrors sessionEdited (#449).
  function updateSaveIndicator() {
    const btn = document.getElementById('project-save-btn');
    if (btn !== null) btn.classList.toggle('dirty', sessionEdited === true);
  }

  // Flattened project export (#455): build a fresh .hyperaudio around a
  // RENDERED export — the render becomes the new project's original media
  // (relative to it nothing is "derived", spec § 1.1), the re-timed
  // struck-free transcript its transcript. Called by the media-export modal
  // with the artifacts it already produced; this module contributes what it
  // owns (texts, provenance, options, the container layers). Deliberate
  // differences from a Save/Export of the current project:
  //   - envelope: null — this is a NEW document, not a round-trip of the
  //     opened one, so no unknown-field preservation applies;
  //   - hasOriginal: false — the origin transcript no longer matches the
  //     rendered timeline, so transcript.original.json is not carried over;
  //   - gapRemoval disabled — the cuts are baked into the media; replaying
  //     them on the new timeline would cut twice.
  // parts: { html, captionsVtt, media: {name, data(Blob), mimeType,
  //          durationSeconds}, title }  →  Promise<Blob>
  // The new project a flattened export describes, as the parts a container
  // or a library entry is written from: { state, json, safeName }. Shared by
  // the download (buildFlattenedProjectBlob) and Add to Recents
  // (addFlattenedProject, #693), so the two cannot describe it differently.
  function flattenedProject(parts) {
    // parts.base: the state captured when the export started (#656), so a
    // container built after a long render describes the project that was
    // exported, not whatever the editor holds by then.
    const base = parts.base || gather();
    const transcript = htmlToJSON(parts.html);
    const safeName = sanitizeMediaFilename(parts.media.name);
    const now = nowIso();
    const state = Object.assign({}, base, {
      envelope: null,
      created: now,
      modified: now,
      media: {
        kind: 'original',
        path: MEDIA_DIR + safeName,
        url: null,
        filename: safeName,
        mimeType: parts.media.mimeType || (parts.media.data && parts.media.data.type) || '',
        durationSeconds: parts.media.durationSeconds || 0,
        sizeBytes: parts.media.data.size,
      },
      options: Object.assign({}, base.options, {
        gapRemoval: Object.assign({}, base.options.gapRemoval, { enabled: false }),
      }),
      texts: Object.assign({}, base.texts,
        parts.title ? { title: String(parts.title) } : {}),
      hasOriginal: false,
      transcript,
      html: parts.html,
    });
    const project = buildProjectJson(state);
    const valid = validateProjectJson(project);
    if (!valid.ok) {
      throw new Error('The flattened project failed validation: '
        + valid.errors.map((e) => e.code).join(', '));
    }
    return { state, json: serializeProjectJson(project), safeName };
  }

  async function buildFlattenedProjectBlob(parts) {
    const { json, safeName } = flattenedProject(parts);
    return zipProject({
      json,
      html: parts.html,
      captionsVtt: parts.captionsVtt || '',
      media: { name: safeName, data: parts.media.data },
    }, await loadJSZip(), 'blob');
  }

  // Add to Recents (#693): the same new project, written straight into the
  // library as a project of its own — saved state, media and index entry —
  // WITHOUT opening it, so the project on screen stays where it is. Its media
  // is the rendered file, so it is independent of the project it came from.
  // parts as for buildFlattenedProjectBlob → Promise<the new project's id>;
  // throws when the library is unavailable or the write fails, leaving no
  // half-written project behind.
  async function addFlattenedProject(parts) {
    if (!opfsAvailable) throw new Error('The project library is not available in this browser.');
    const { state, json, safeName } = flattenedProject(parts);
    const id = newProjectId();
    try {
      const dir = await getProjectDir(id, true);
      await writeFileTo(dir, SAVED_FILE, JSON.stringify({
        json,
        html: parts.html,
        captionsVtt: parts.captionsVtt ? parts.captionsVtt : null,
      }));
      const media = await getMediaDir(id, true);
      await writeFileTo(media, safeName, parts.media.data);
      const written = (await (await media.getFileHandle(safeName)).getFile()).size;
      if (written !== parts.media.data.size) {
        throw new Error('media write incomplete: ' + written + ' of ' + parts.media.data.size + ' bytes');
      }
      await touchLibraryEntry(id, state, { saved: true, active: false });
    } catch (e) {
      await deleteProjectDir(id);   // best-effort: an orphan beats a published bad project
      throw e;
    }
    return id;
  }

  // Export Project (.hyperaudio): build the container and download it — the
  // ONLY path that downloads. Saving is the silent OPFS commit (saveProject);
  // export is how a portable copy leaves the browser. asSave marks the two
  // fallback contexts where the container IS the save (native bridge, no
  // OPFS) so success clears the dirty state there — a plain export never
  // touches it.
  let exportInFlight = false;
  async function exportProject(opts) {
    if (exportInFlight) {
      // Returning false silently (as this did) is the same dead end that makes
      // a user click again in the first place — the build is slow and, before
      // #502, invisible. Say what is happening instead.
      showProgress('Still building the project file…', 2000);
      return false;
    }
    exportInFlight = true;
    const token = beginProgress();
    try {
      flushTranscriptMaintenanceBarrier('sanitise-project-export');
      return await exportProjectInner(!!(opts && opts.asSave), token);
    } finally {
      exportInFlight = false;
      hideProgress(token);
    }
  }

  async function exportProjectInner(asSave, token) {
    const identityAtStart = identityGeneration;
    // Before the first await: the click is acknowledged even if resolving the
    // media out of OPFS takes a moment.
    showProgress('Preparing the project file…', 0, token);
    let mediaFile = await resolveMediaFile();
    const player = document.querySelector('#hyperplayer');
    // Media on an embedder scheme exports self-contained — the bytes are
    // fetched through the embedder's scheme handler for THIS archive only.
    // Deliberately no session.mediaFile / session.mediaFileFromUrl caching
    // and no writeMediaOnce(): the OPFS working copy must stay kind "link"
    // (the media's one durable copy lives on the embedder's side).
    const embedderSrc = player !== null && isEmbedderLinkUrl(player.src) ? player.src : null;
    const remoteSrc = player !== null && /^https?:/i.test(player.src) ? player.src : null;
    let saveAsLink = false;
    let embedderMedia = null;
    let deferEmbedToBridge = null;

    if (mediaFile === null && embedderSrc !== null) {
      const embedBridge = window.hyperaudioProjectBridge;
      if (embedBridge && typeof embedBridge.save === 'function') {
        // With a bridge registered, do NOT pull the media through the page —
        // a full-file fetch through the embedder's scheme handler contends
        // with the player's own streaming and starves playback right after a
        // save. The container is built link-kind with no media entry; the
        // bridge embeds the bytes natively (it has the file) and flips the
        // descriptor to "original" before the archive lands.
        deferEmbedToBridge = embedderSrc;
        saveAsLink = true; // container carries the link; the bridge upgrades it
      } else {
        try {
          showProgress('Reading the media…', 0, token);
          mediaFile = await fetchRemoteMediaFile(embedderSrc);
          embedderMedia = mediaFile;
        } catch (e) {
          // The host application's scheme handler could not produce the file —
          // moved, renamed, permissions changed, or not ready yet. Same
          // treatment as the remote branch below (#574): explain it and offer
          // the link save, rather than throwing a raw 'Failed to fetch' and
          // losing the save entirely. No server is involved here, so the
          // wording says what actually happened.
          const proceed = await projectConfirm('The application could not provide the media file, so it cannot be embedded in the project file.\n\nSave the project with a LINK to the media instead? The file will contain all your work, but opening it will need the application to find that media again.', 'Save with link', 'Cancel');
          if (!proceed) return false;
          saveAsLink = true;
        }
      }
    }
    if (mediaFile === null && remoteSrc !== null) {
      if (session.mediaFile !== null && session.mediaFileFromUrl === remoteSrc) {
        mediaFile = session.mediaFile; // already embedded by a previous save of this project
      } else {
        try {
          // a full media download over the network — the one step that can
          // take longer than the packing, so it gets its own message
          showProgress('Downloading the media…', 0, token);
          mediaFile = await fetchRemoteMediaFile(remoteSrc);
          session.mediaFile = mediaFile;
          session.mediaFileFromUrl = remoteSrc;
          await writeMediaOnce(); // the working copy becomes self-contained too
        } catch (e) {
          // CORS or network said no: fall back to a link save (§ 7.2), declared.
          const proceed = await projectConfirm('The remote media cannot be downloaded by the browser (the server does not allow it), so it cannot be embedded in the file.\n\nSave the project with a LINK to the URL instead? The file will contain all your work, but playing it back will need internet access and the URL staying available.', 'Save with link', 'Cancel');
          if (!proceed) return false;
          saveAsLink = true;
        }
      }
    }
    if (mediaFile === null && !saveAsLink) {
      await projectAlert('No media loaded — there is nothing to save yet.');
      return false;
    }

    const lowMem = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory < 4;
    const warnAt = lowMem ? LARGE_MEDIA_WARN_BYTES_LOWMEM : LARGE_MEDIA_WARN_BYTES;
    if (mediaFile !== null && mediaFile.size > warnAt) {
      const mb = Math.round(mediaFile.size / (1024 * 1024));
      if (!(await projectConfirm(`The media file is large (~${mb} MB). Building the .hyperaudio file needs roughly that much memory and may take a while.`, 'Continue', 'Cancel'))) {
        return false;
      }
    }

    session.active = true;
    if (session.created === null) session.created = nowIso();

    const editAtGather = editGeneration;
    const state = gather();
    // In-page fallback (no bridge): the gathered descriptor says "link"
    // (the session cache was never touched), but this archive carries the
    // bytes — so the CONTAINER's descriptor becomes a normal self-contained
    // "original". The working copy keeps gathering "link".
    if (embedderMedia !== null && state.media && state.media.kind === 'link') {
      const safeName = sanitizeMediaFilename(embedderMedia.name);
      state.media = {
        kind: 'original',
        path: MEDIA_DIR + safeName,
        url: null,
        filename: safeName,
        mimeType: embedderMedia.type || '',
        durationSeconds: state.media.durationSeconds,
        sizeBytes: embedderMedia.size,
      };
    }
    // The origin travels in every save (spec § 5): the in-memory copy is the
    // primary source (also covers browsers without OPFS); work/ carries it
    // across reloads.
    let originalJson = session.originalJson;
    if (originalJson === null && opfsAvailable && session.projectId !== null) {
      try {
        originalJson = await readTextFrom(await getProjectDir(session.projectId, false), ENTRY.original);
      } catch (e) { /* no project dir yet */ }
    }
    state.hasOriginal = originalJson !== null;

    showProgress('Packaging the project file…', 0, token);
    const JSZipImpl = await loadJSZip();
    let lastPercent = -1;
    const blob = await zipProject({
      json: serializeProjectJson(buildProjectJson(state)),
      html: state.html,
      originalJson,
      captionsVtt: getCaptionsVtt() || null,
      media: mediaFile !== null ? { name: mediaFile.name, data: mediaFile } : null,
    }, JSZipImpl, 'blob', (meta) => {
      // JSZip fires this very frequently; only repaint on a whole percent
      const percent = Math.floor(meta.percent);
      if (percent === lastPercent) return;
      lastPercent = percent;
      showProgress('Packaging the project file… ' + percent + '%', 0, token);
    });

    const safeTitle = (state.texts.title || 'project')
      .replace(/\.hyperaudio$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-').trim() || 'project';
    const suggestedName = safeTitle + FILE_EXTENSION;

    // Native bridge hook (#449): an embedding app (a native wrapper with its
    // own filesystem access) registers window.hyperaudioProjectBridge before
    // load and receives the finished archive instead of a browser download —
    // one save path for web and native, no injected UI. Returning false
    // declines, and the browser download proceeds as the fallback.
    const bridge = window.hyperaudioProjectBridge;
    if (bridge && typeof bridge.save === 'function') {
      let handled = false;
      try {
        // The third argument tells the bridge which media to embed natively
        // (see deferEmbedToBridge above). Bridges that don't understand it
        // simply ignore the extra argument.
        handled = (await bridge.save(blob, suggestedName,
          deferEmbedToBridge !== null ? { embedMediaFromUrl: deferEmbedToBridge } : undefined)) !== false;
      } catch (e) {
        console.warn('hyperaudio-save: bridge save failed, falling back to download', e);
      }
      if (!handled) {
        triggerDownload(blob, suggestedName);
      }
    } else {
      triggerDownload(blob, suggestedName);
    }

    // Mark clean only if this save still belongs to the current document AND
    // no edit landed while the container was being built (#448) — otherwise
    // the download is real but the session stays dirty.
    // Only the save-fallback contexts mark clean (and only if this container
    // still belongs to the current document and no edit landed while it was
    // built, #448) — a plain export is a copy, not a save.
    if (asSave && identityGeneration === identityAtStart && editGeneration === editAtGather) {
      sessionEdited = false;
      updateSaveIndicator();
    }
    return true;
  }

  // One open at a time (#504). openFromFile is await-heavy — unzip, draft
  // flush, apply, OPFS seeding — and the file input called it directly, so a
  // second open starting mid-flight interleaved with the first at every await
  // point: two library entries, and session.projectId, the OPFS lock and the
  // media write left in an order neither call controlled. The export path has
  // refused concurrent runs since #448; this is the same guard for the way in.
  let openInFlight = false;

  async function openFromFile(file) {
    if (openInFlight) {
      showProgress('Still opening a project — one at a time.', 2000);
      return;
    }
    openInFlight = true;
    const token = beginProgress();
    try {
      return await openFromFileInner(file, token);
    } finally {
      openInFlight = false;
      hideProgress(token);
    }
  }

  async function openFromFileInner(file, token) {
    leaveTranscriptionView(); // #525: the busy styling must not follow us
    // Parse and validate BEFORE the replace-confirmation: asking permission
    // to replace the current project and THEN refusing the file meant the
    // user consented to a replacement that never happened (prepare → confirm
    // → apply, the #448 ordering).
    let loaded;
    try {
      // Before the first await: opening a real project reads the whole media
      // into memory twice (unzip, then the File wrapper) and seeds OPFS with
      // it, which is seconds of nothing on screen (#503).
      showProgress('Opening the project file…', 0, token);
      const JSZipImpl = await loadJSZip();
      let lastPercent = -1;
      loaded = await unzipProject(file, JSZipImpl, (meta) => {
        const percent = Math.floor(meta.percent);
        if (percent === lastPercent) return;
        lastPercent = percent;
        showProgress('Reading the media… ' + percent + '%', 0, token);
      });
    } catch (e) {
      const messages = {
        'version-major': 'This project was saved by a newer version of the editor and cannot be opened here. Please update the editor.',
        'media-kind': 'This project uses a media formula this editor does not support yet. Please update the editor.',
        'entry-too-large': 'This file contains an oversized entry and was refused for safety.',
        'entry-invalid-utf8': 'This file contains invalid text encoding and was refused.',
        'media-compressed': 'This file stores its media compressed, which the format forbids — it was refused for safety.',
        'unreadable': 'This is not a readable .hyperaudio file.',
      };
      await projectAlert(messages[e.code] || messages['unreadable']);
      return;
    }

    showProgress('Loading the project…', 0, token);
    // No discard dialog (#456): the outgoing project's pending draft flushes
    // to its own directory and stays in the library — opening loses nothing.
    // The dialog existed only because there was one work slot.
    if (!(await flushOrConfirmLeaving())) return false;

    let reconcileNow = null; // § 7.3: original-kind container missing its media entry
    if (loaded.mediaData !== null && loaded.mediaEntryName !== null) {
      const mimeType = loaded.project !== null ? (loaded.project.media.mimeType || '') : '';
      loaded.mediaFile = new File([loaded.mediaData], loaded.mediaEntryName, { type: mimeType });
    } else {
      loaded.mediaFile = null;
      if (!loaded.recovered && loaded.project.media.kind === 'link') {
        await projectAlert('Note: this project references its media by URL — it is not self-contained. Playback will use the remote URL.');
      } else if (!loaded.recovered && loaded.project.media.kind === 'original') {
        reconcileNow = loaded.project.media;
      }
    }

    suppressCapture = true;
    try {
      apply(loaded);

      // Hydrate the session and seed a NEW project directory so the autosave
      // continues from here. Every open makes a fresh library entry (#456) —
      // identity is OPFS-native, so re-opening the same file twice simply
      // creates a second entry.
      releaseProjectLock();
      session.active = true;
      session.projectId = opfsAvailable ? newProjectId() : null;
      session.created = (!loaded.recovered && loaded.project.created) || nowIso();
      session.provenance = (!loaded.recovered && loaded.project.provenance) || null;
      session.language = (!loaded.recovered && loaded.project.texts && loaded.project.texts.language) || '';
      session.mediaFile = loaded.mediaFile;
      session.mediaFileFromUrl = null;
      session.pendingReconcile = (!loaded.recovered && loaded.project.media.kind === 'link')
        ? loaded.project.media : null;
      session.hasOriginal = loaded.originalText !== null;
      session.originalJson = loaded.originalText;
      session.envelope = loaded.recovered ? null : loaded.project;
      sessionEdited = false; // the opened file IS the downloaded state
      identityGeneration += 1; // a different document now owns the session
      updateSaveIndicator();
      signalDocumentIdentity('project-file-open');

      if (opfsAvailable && session.projectId !== null) {
        await acquireProjectLock(session.projectId); // fresh id: always granted
        const dir = await getProjectDir(session.projectId, true);
        if (loaded.originalText !== null) await writeFileTo(dir, ENTRY.original, loaded.originalText);
        await writeMediaOnce();
      }
    } finally {
      suppressCapture = false;
    }
    // The opened file IS the saved state: commit it, no draft — the fresh
    // entry starts clean. Its place in Recents is when it was last EDITED,
    // the file's own `modified`, as its `created` is carried over too (#698):
    // opening it is not an edit. (Opening does make it the project a reload
    // returns to — that is lastActiveAt's job.)
    if (opfsAvailable && session.projectId !== null) {
      await commitInitialState(session.projectId,
        loaded.recovered ? undefined : Date.parse(loaded.project.modified));
    }

    if (loaded.warnings.length > 0) {
      console.warn('hyperaudio-save: opened with warnings:', loaded.warnings);
      if (loaded.recovered) {
        await projectAlert('The project file was not fully conformant; the transcript was recovered from its HTML copy. Saving again will produce a fully conformant file.');
      }
    }

    if (reconcileNow !== null) {
      offerMediaReconciliation(reconcileNow);
    }
  }

  /* ==========================================================================
   * Media reconciliation (spec § 7.3): when a project's media is unavailable
   * (link URL unreachable, or an original-kind container missing its media
   * entry), offer to re-attach a local copy. Verification is heuristic — size
   * and filename when recorded, duration once metadata loads — and the next
   * save makes the project self-contained again (kind "original").
   * ======================================================================== */

  let reconcileTarget = null;
  let reconcileInput = null;

  async function offerMediaReconciliation(desc) {
    // Embedder-scheme links reconcile on the embedder's side. The in-page
    // re-attach cannot run in every embedded WebView (a programmatic
    // file-input click is blocked in WKWebView), and attaching in-page would
    // writeMediaOnce() the bytes into OPFS — embedder media deliberately
    // lives outside the browser. The embedder re-points its scheme handler
    // and reloads the player instead.
    if (isEmbedderLinkUrl(desc.url) && typeof window.hyperaudioMediaReconcileHandler === 'function') {
      window.hyperaudioMediaReconcileHandler({
        url: desc.url,
        filename: desc.filename || '',
        sizeBytes: desc.sizeBytes || 0,
        durationSeconds: desc.durationSeconds || 0,
      });
      return;
    }
    const why = desc.url
      ? 'The media URL this project points to cannot be played (offline, moved, or gone).'
      : 'The media file is missing from the project container.';
    const proceed = await projectConfirm(why + '\n\nThe text is loaded and editable. If you have the media on this computer you can re-attach it now — the next save will make the project self-contained again.', 'Choose media file', 'Not now');
    if (!proceed) return;
    reconcileTarget = desc;
    reconcileInput.value = '';
    reconcileInput.click();
  }

  async function attachReconciledMedia(file, desc) {
    const doubts = [];
    if (desc.sizeBytes > 0 && desc.sizeBytes !== file.size) doubts.push('its size differs from the saved project');
    if (desc.filename && desc.filename !== file.name) doubts.push('its name differs (project media was "' + desc.filename + '")');
    if (doubts.length > 0
        && !(await projectConfirm('This may not be the right file: ' + doubts.join('; ') + '.', 'Attach anyway', 'Cancel'))) {
      return;
    }
    const player = document.querySelector('#hyperplayer');
    session.mediaFile = file;
    session.mediaFileFromUrl = null;
    session.pendingReconcile = null;
    player.src = URL.createObjectURL(file);
    if (desc.durationSeconds > 0) {
      player.addEventListener('loadedmetadata', function check() {
        player.removeEventListener('loadedmetadata', check);
        if (Number.isFinite(player.duration) && Math.abs(player.duration - desc.durationSeconds) > 2) {
          projectAlert('Warning: the attached media lasts ~' + Math.round(player.duration) + 's but the project was saved with ~' + Math.round(desc.durationSeconds) + 's — it may be the wrong file.');
        }
      });
    }
    writeMediaOnce();
    scheduleAutosave();
  }

  /* ==========================================================================
   * Project switching, boot restore and the library operations (#456)
   * ======================================================================== */

  // Read a project's working state from its directory — the DRAFT when one
  // exists (the edits made since the last Save), else the saved state.
  // Returns {project, captionsVtt, mediaFile, originalText, fromDraft} or
  // null when both are missing/unreadable/invalid (the caller leaves the
  // editor untouched).
  async function readProjectFiles(id) {
    try {
      const dir = await getProjectDir(id, false);
      // The draft is the unsaved work and normally the newer file. Not
      // always (#659): a save whose draft retirement failed, or a crash
      // between writing the save and removing the draft, leaves an OLDER
      // draft beside a newer save, and restoring the draft then rolls the
      // document back. The files' own modification times decide.
      let fromDraft = true;
      let stateText = null;
      const draftFile = await fileOrNull(dir, DRAFT_FILE);
      const savedFile = await fileOrNull(dir, SAVED_FILE);
      if (draftFile !== null && !(savedFile !== null && savedFile.lastModified > draftFile.lastModified)) {
        stateText = await draftFile.text();
      } else if (savedFile !== null) {
        fromDraft = false;
        stateText = await savedFile.text();
      }
      if (stateText === null) return null;
      let jsonText = null;
      let captionsVtt = null;
      try {
        const snapshot = JSON.parse(stateText);
        jsonText = typeof snapshot.json === 'string' ? snapshot.json : null;
        captionsVtt = typeof snapshot.captionsVtt === 'string' ? snapshot.captionsVtt : null;
      } catch (e) {
        console.warn('hyperaudio-save: unreadable project state file', e);
        return null;
      }
      if (jsonText === null) return null;
      const project = JSON.parse(jsonText);
      const validation = validateProjectJson(project);
      if (!validation.ok) {
        console.warn('hyperaudio-save: working copy failed validation', validation.errors);
        return null;
      }
      const mediaFile = project.media.kind === 'original'
        ? await readMediaFileFromProject(id, project.media.filename) : null;
      const originalText = await readTextFrom(dir, ENTRY.original);
      return { project, captionsVtt, mediaFile, originalText, fromDraft };
    } catch (e) {
      return null; // directory gone or OPFS refused
    }
  }

  // Replay project files into the editor and hydrate the session — shared by
  // boot restore and panel switches. prepare → apply ordering (#448): callers
  // read the files BEFORE tearing anything down.
  function applyProjectFiles(id, files) {
    const project = files.project;
    apply({ recovered: false, project, captionsVtt: files.captionsVtt, mediaFile: files.mediaFile });
    session.active = true;
    session.projectId = id;
    markProjectActive(id);   // this is now the project you are looking at
    identityGeneration += 1; // a different document owns the session now
    session.created = project.created || nowIso();
    session.provenance = project.provenance || null;
    session.language = (project.texts && project.texts.language) || '';
    session.mediaFile = files.mediaFile;
    session.mediaFileFromUrl = null;
    session.pendingReconcile = project.media.kind === 'link' ? project.media : null;
    retranscribeTarget = null; // a project taking the screen is not the one armed (#677)
    // A project whose own media file is missing from storage (a save that
    // failed or was cut short, #738) says so and offers to take it back,
    // as one opened from a file without its media does.
    if (project.media.kind === 'original' && files.mediaFile === null && !mediaWritesInFlight.has(id)) {
      setTimeout(() => offerMediaReconciliation(project.media), 0);
    }
    session.hasOriginal = files.originalText !== null;
    session.originalJson = files.originalText;
    session.envelope = project; // §8.1: a save after restore must preserve unknown fields too
    // Clean restore: what's on screen IS the saved state, so sign it — an
    // undo can then find its way back to clean. A draft restore leaves the
    // signature unknown (the saved state is not what's on screen), which
    // keeps the previous always-dirty behaviour for that case.
    savedSignature = files.fromDraft ? null : stateSignature();
    signalDocumentIdentity('project-library-open');
  }

  // Switching asks nothing and loses nothing (#456): flush the outgoing
  // project's pending draft to its own directory, hand the editor to the
  // incoming one (draft first — its unsaved edits come back, still dirty),
  // move the per-project lock. Returns false (editor untouched) when the
  // target can't be read.
  /* --------------------------------------------------------------------------
   * Pending transcription as a first-class Recents citizen (#525). From the
   * moment an engine starts, the transcription appears as an in-progress row
   * (virtual — in memory only, so a reload, which kills the engine anyway,
   * leaves no stuck entry). Clicking it switches back to the live loader:
   * the local engines update progress via a null-guarded
   * '#hypertranscript .transcribing-msg' lookup, so re-rendering the captured
   * loader markup lets their message and elapsed time resume painting.
   *
   * Detection is the engines' own signal: they call setTranscriptBusy(true)
   * right after writing their loader, and (false) on completion or error —
   * wrapped here the same way setTranscriptionInfo is. Completion is the
   * birth (hyperaudioInit); busy(false) with no timed spans in the transcript
   * is a failure or cancellation, and the row leaves with the engine.
   * ----------------------------------------------------------------------- */
  let pendingTranscription = null; // { name, loaderHtml } — the row and the view
  // The transcription's IDENTITY (file, URL marker, player src) lives longer
  // than the row: Parakeet's worker can report a phantom error (#529) — which
  // takes the row down, correctly, since the engine SAYS it died — and then
  // recover and complete anyway. If the identity died with the row, that
  // recovered birth stole the name, media and video of whatever project the
  // user was viewing. The identity survives until a birth consumes it, a new
  // transcription replaces it, or a user-initiated import clears it.
  let pendingIdentity = null; // { file, fromUrl, playerSrc, name }
  // Whether the transcription's own view (its loader) has the screen. It does
  // from the moment the engine starts, loses it when the user opens a project,
  // and gets it back when they click the in-progress row. What a finished
  // transcription does next turns on this (#715).
  let pendingOnScreen = false;
  // an engine ended without a transcript while its loader had the screen
  // (#763): the next notice is its error card, and no project owns the
  // screen from then. Whisper paints a successful transcript after the same
  // signal, so hyperaudioInit, and the next start, take the flag down.
  let errorOnScreen = false;
  // What the engine reported about a run that finishes off screen: kept here
  // rather than on the session, which by then describes the open project.
  let pendingProvenance = null; // { provenance, language }

  /* Retranscribe (#677). A transcription started from a Recents row's
   * Retranscribe item replaces THAT project's transcript instead of making a
   * new project. The target is armed when the item opens the Transcribe
   * dialog (library.retranscribe), committed when one of the engines' submit
   * buttons is pressed, and consumed at the engine's busy signal, where it
   * rides on the pending identity to the completion, on screen or in the
   * background. The engines know nothing of it. Every submit button and the
   * dialog's close button are labels for the same checkbox, so the checkbox
   * change alone cannot tell a submit from a close: the submit's click comes
   * first and marks the target committed, and a change without that mark,
   * or one that opens the dialog afresh, disarms it. Opening another project
   * and an import disarm it too. */
  let retranscribeTarget = null; // { id, name, committed }
  let birthReplaces = null;      // the id an on-screen completion replaces, read by onNewTranscript
  // A submit button says so itself (#768): the marker on the element, rather
  // than a list of ids here, so an engine outside this repository, a host's
  // own dialog say, commits by the same rule as the five in index.html.
  const SUBMIT_LABELS = '[data-transcribe-submit]';

  // options.committed: the caller has already decided the next busy signal
  // is the replacement (#768), a host that runs its own engine without the
  // editor's dialog has, by the time it starts. Closing the Transcribe
  // dialog without transcribing still disarms it, as for a button's commit.
  async function armRetranscribe(id, options) {
    if (!opfsAvailable || id === null || id === undefined || session.projectId !== id) return false;
    const lib = await readLibrary();
    const entry = lib.projects.find((p) => p.id === id);
    if (entry === undefined) return false;
    const committed = !!(options && options.committed === true);
    retranscribeTarget = { id, name: entry.name || 'project', committed };
    return true;
  }
  document.addEventListener('click', (e) => {
    if (retranscribeTarget === null || !(e.target instanceof Element)) return;
    const label = e.target.closest(SUBMIT_LABELS);
    if (label !== null && !label.classList.contains('btn-disabled')) retranscribeTarget.committed = true;
  }, true);
  document.addEventListener('change', (e) => {
    if (retranscribeTarget === null || !e.target || e.target.id !== 'transcribe-modal') return;
    if (e.target.checked === true || !retranscribeTarget.committed) retranscribeTarget = null;
  });

  function pendingTranscriptionInfo() {
    return pendingTranscription === null ? null : { name: pendingTranscription.name };
  }

  // What is BEING TRANSCRIBED, which is not the same question as what is open
  // (#612). The engine contract puts the transcription's media on the player
  // before setTranscriptBusy(true), so the player is the authority here; the
  // session is the authority on the open project. Asking the session first
  // labelled a URL transcription with the previous project's name, because a
  // URL leaves session.mediaFile holding the outgoing project's File and it
  // won on the first line.
  //
  // A local file is unaffected: it gives the player a blob: src, which is not
  // a link URL, so the answer still comes from session.mediaFile — which by
  // then is the chosen file, having been overwritten on the way in.
  function mediaDisplayName() {
    const player = document.getElementById('hyperplayer');
    const src = player !== null ? player.src : '';
    if (isLinkUrl(src)) { // http(s) or a declared embedder scheme
      try {
        const leaf = decodeURIComponent(new URL(src).pathname.split('/').pop() || '');
        if (leaf !== '') return leaf;
      } catch (e) { /* fall through */ }
    }
    if (session.mediaFile !== null && session.mediaFile.name) return session.mediaFile.name;
    return 'Transcription';
  }

  {
    const originalSetBusy = window.setTranscriptBusy;
    if (typeof originalSetBusy === 'function') {
      window.setTranscriptBusy = function (busy) {
        try {
          // The loader is read from #hypertranscript below, which the captions
          // view takes off the page: leave it first (#787), as the original
          // does for engines that call it directly.
          if (busy === true && typeof window.leaveCaptionsView === 'function') window.leaveCaptionsView();
          const t = document.getElementById('hypertranscript');
          if (busy === true && t !== null) {
            // Carry the transcription's own IDENTITY, not just its loader:
            // switching away replaces session.mediaFile and the player src
            // with the other project's, and the birth reads both — so a
            // completion while viewing another project named the new project
            // after the OTHER file and, worse, paired the transcript with the
            // other project's media. Captured here, restored at the birth.
            const player = document.getElementById('hyperplayer');
            pendingTranscription = { name: mediaDisplayName(), loaderHtml: t.innerHTML };
            // A URL transcription's identity is the URL: the File in the
            // session belongs to the project that was open, and restoring it
            // at the birth is how that project's media and picture were
            // written into the new one.
            const playerSrc = player !== null ? player.src : '';
            const fileIsThisMediums = !isLinkUrl(playerSrc) || session.mediaFileFromUrl === playerSrc;
            pendingIdentity = {
              file: fileIsThisMediums ? session.mediaFile : null,
              fromUrl: fileIsThisMediums ? session.mediaFileFromUrl : null,
              playerSrc,
              name: pendingTranscription.name,
            };
            // Retranscribe (#677): this run replaces the armed project, which
            // is the one on screen, and the in-progress row carries its name
            if (retranscribeTarget !== null && retranscribeTarget.committed
                && session.projectId === retranscribeTarget.id) {
              pendingIdentity.replaceId = retranscribeTarget.id;
              pendingIdentity.startedAt = Date.now();
              pendingIdentity.name = retranscribeTarget.name;
              // the in-progress row says which project, beside that project's own row
              pendingTranscription.name = 'Retranscribing ' + retranscribeTarget.name;
            }
            retranscribeTarget = null;
            pendingOnScreen = true;
            errorOnScreen = false;
            pendingProvenance = null;
            // The summary and the topics on screen belong to the project that
            // has just left it. Only Deepgram writes them, and it does so
            // after this for its own run, so every other engine's project was
            // born carrying the previous project's summary and topics, saved
            // with it and shown in its info panel as if they were its own.
            ['summary', 'topics'].forEach((id) => {
              const el = document.getElementById(id);
              if (el !== null) el.textContent = '';
            });
            // ENGINE state, distinct from the transcript's aria-busy VIEW
            // state (which switching away deliberately clears): the NEW /
            // transcribe entry points grey on this class, so the gate holds
            // while the engine runs in the background too.
            document.documentElement.classList.add('ha-transcribing');
            // The player already holds the transcription's media, but the
            // caption <track> still holds the PREVIOUS project's vtt — left
            // alone, playing the transcribing video shows the old captions.
            // The one door also arms the late-write guard, so caption.js
            // can't re-apply the stale vtt on the new media's loadedmetadata.
            applyCaptionTrack('', { mode: 'disabled' });
            notifyLibraryChanged(false);
          } else if (busy === false && pendingTranscription !== null) {
            // success is announced by hyperaudioInit (the birth clears the row
            // there); busy(false) with no timed spans means the engine ended
            // without a transcript — an error, and the row goes with it
            if (t === null || t.querySelector('span[data-m]') === null) {
              pendingTranscription = null;
              document.documentElement.classList.remove('ha-transcribing');
              // The identity stays: an engine that signals an error and then
              // completes anyway (a measured Parakeet failure) still has its
              // transcript named and paired right at the birth.
              // Whether the error card is about to take the screen (#763) is
              // decided at the card, not here: Whisper signals busy(false)
              // before it paints a successful transcript too.
              errorOnScreen = pendingOnScreen;
              notifyLibraryChanged(false);
            }
          }
        } catch (e) { /* observing only — never break the engine's call */ }
        return originalSetBusy.apply(this, arguments);
      };
    }
  }

  // An engine's notice while its transcription runs in the background (#763).
  // The loader was painted when the engine started, on screen, so a notice
  // now is its error card, and the screen belongs to the project the user
  // moved to: painted there it would cover that project's transcript, and
  // the loader row would stay until the next hyperaudioInit, since busy(false)
  // cannot tell this error from a completion about to be kept. The card is
  // not painted. The row and the identity go, and the corner notice says
  // what the card would have said. The engines that paint their cards
  // without showTranscriptNotice are not covered here.
  {
    const originalShowNotice = window.showTranscriptNotice;
    if (typeof originalShowNotice === 'function') {
      window.showTranscriptNotice = function (html) {
        try {
          // The error card takes the screen (#763), over the previous
          // project's media and transcript, both gone from view when the
          // engine started: its row lit up again as the loader row went, as
          // if the error were its. No project owns the screen now, as while
          // the loader ran. The identity stays, as at the busy signal.
          if (errorOnScreen) {
            errorOnScreen = false;
            if (session.projectId !== null) {
              releaseProjectLock();
              session.projectId = null;
              sessionEdited = false;
              updateSaveIndicator();
              notifyLibraryChanged(false);
            }
          } else if (pendingTranscription !== null && pendingOnScreen === false && session.projectId !== null) {
            const name = pendingTranscription.name;
            pendingTranscription = null;
            document.documentElement.classList.remove('ha-transcribing');
            notifyLibraryChanged(false);
            const holder = document.createElement('div');
            holder.innerHTML = String(html).replace(/<br\s*\/?>/gi, ' ');
            const said = holder.textContent.replace(/\s+/g, ' ').trim()
              .replace(/^Sorry\.\s*/, '').replace(/^Transcription failed\.\s*/, '');
            showReadyNotice({ id: null, name, note: '“' + name + '” was not transcribed. ' + said });
            return;
          }
        } catch (e) { /* observing only — never break the engine's call */ }
        return originalShowNotice.apply(this, arguments);
      };
    }
  }

  // Registered at module load, BEFORE wireCapture registers onNewTranscript —
  // so the pending identity is restored before the birth gathers it.
  document.addEventListener('hyperaudioInit', () => {
    errorOnScreen = false; // a transcript came after all
    if (pendingIdentity !== null) {
      session.mediaFile = pendingIdentity.file;
      session.mediaFileFromUrl = pendingIdentity.fromUrl;
      const player = document.getElementById('hyperplayer');
      // An HLS URL plays through hls.js, which turns the player's src into a
      // blob: MediaSource and records the real URL in data-media-ref
      // (js/hls-source.js): that player already holds the transcription's
      // media, and putting the .m3u8 URL back on it would break playback.
      if (player !== null && pendingIdentity.playerSrc
          && player.src !== pendingIdentity.playerSrc
          && player.dataset.mediaRef !== pendingIdentity.playerSrc) {
        player.src = pendingIdentity.playerSrc; // the transcription's own media back on the player
      }
      birthReplaces = pendingIdentity.replaceId || null; // Retranscribe (#677): onNewTranscript reads it
      pendingIdentity = null;
    }
    if (pendingTranscription !== null) {
      pendingTranscription = null;
      document.documentElement.classList.remove('ha-transcribing');
      notifyLibraryChanged(false);
    }
  });

  /* --------------------------------------------------------------------------
   * A transcription that finishes while the user is in another project (#715)
   * is saved to Recents and left there. It used to land on screen like any
   * other: the engines write their result straight into #hypertranscript, so
   * the project being worked on was replaced mid-sentence, the player moved to
   * the new media, and whatever had been typed inside the autosave delay was
   * lost with the view.
   *
   * The engines ask first. hyperaudioTranscriptionInBackground() says whether
   * the screen belongs to a project, so they can hold back the writes they
   * make on the way (player position, summary, caption track). Then
   * hyperaudioKeepTranscription({ html, summary, topics, info }) takes the
   * result: true means it is being written as a project of its own and the
   * engine must touch nothing. The project is what a birth on screen would
   * have made (origin, media, provenance, saved state), written directly, the
   * way Add to Recents writes one (#693).
   * ----------------------------------------------------------------------- */
  function transcriptionInBackground() {
    return opfsAvailable && pendingIdentity !== null && pendingOnScreen === false
      && session.active === true && session.projectId !== null;
  }
  window.hyperaudioTranscriptionInBackground = transcriptionInBackground;

  // What an engine's report says about a transcription, as the provenance a
  // project records and the language it is in: { provenance, language }.
  // named: the file, or the address, that was transcribed.
  function provenanceOf(info, named) {
    const provenance = {
      engine: (info && info.service ? String(info.service) : '').toLowerCase(),
      model: info && info.model ? String(info.model) : '',
      transcribedAt: nowIso(),
    };
    // Optional fields (spec § 3.5, format 1.3) — persisted so the info
    // modal's Time taken / Processing rows survive a reload (#457).
    if (info && typeof info.seconds === 'number' && Number.isFinite(info.seconds)) {
      provenance.seconds = Math.round(info.seconds * 10) / 10;
    }
    if (info && info.device) {
      provenance.device = String(info.device);
    }
    // What a cloud run was billed for and at what rate, so a reopened project
    // shows the same estimated cost as the live run did. Audio length as the
    // service reported it, rate per minute in US dollars as the engine knew
    // it on the day.
    if (info && typeof info.audioSeconds === 'number' && Number.isFinite(info.audioSeconds) && info.audioSeconds > 0) {
      provenance.audioSeconds = Math.round(info.audioSeconds * 1000) / 1000;
    }
    if (info && typeof info.rateUsdPerMinute === 'number' && Number.isFinite(info.rateUsdPerMinute) && info.rateUsdPerMinute > 0) {
      provenance.rateUsdPerMinute = info.rateUsdPerMinute;
    }
    // Where the engine's word times cannot be right (squeezedRanges in
    // js/converters/transcript-words.js), so a reopened project shows the
    // same Timing row. Numbers only: start and end in seconds, the word count.
    if (info && Array.isArray(info.unreliableTiming)) {
      const sound = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
      const stretches = info.unreliableTiming
        .filter((r) => r && sound(r.start) && sound(r.end) && r.end >= r.start)
        .map((r) => (sound(r.words) ? { start: r.start, end: r.end, words: r.words } : { start: r.start, end: r.end }));
      if (stretches.length > 0) provenance.unreliableTiming = stretches;
    }
    // What was really run (#668), recorded at transcription whatever
    // the settings say: TPME exists to "capture what can be known about
    // a transcript at the time of creation … but which may not be
    // capturable later", and a project transcribed with provenance
    // files switched off must still be able to describe itself fully
    // when they are switched on. Never a key or a token: the engines
    // hand over parameters, not credentials.
    if (info && info.modelId) provenance.modelId = String(info.modelId);
    if (info && info.engineVersion) provenance.engineVersion = String(info.engineVersion);
    if (info && info.runtime) provenance.runtime = String(info.runtime);
    if (info && info.parameters !== undefined && info.parameters !== null) {
      try { provenance.parameters = JSON.parse(JSON.stringify(info.parameters)); } catch (e) { /* not plain data */ }
    }
    if (named) provenance.mediaFile = String(named);
    const tag = languageTag(info && info.languageCode) || languageTag(info && info.language);
    return { provenance, language: tag || (info && info.language ? String(info.language) : '') };
  }

  // The file, or the address, a pending transcription was made from
  function pendingMediaName(identity) {
    if (identity.file !== null && identity.file.name) return identity.file.name;
    return isLinkUrl(identity.playerSrc) ? identity.playerSrc : '';
  }

  // Length and whether there is a picture, read off the media itself: the
  // player is on another project's media, so it cannot be asked.
  function probeMedia(src) {
    return new Promise((resolve) => {
      const unknown = { durationSeconds: 0, hasVideo: null };
      if (!src) { resolve(unknown); return; }
      const probe = document.createElement('video');
      let settled = false;
      const done = (answer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        probe.removeAttribute('src');
        try { probe.load(); } catch (e) { /* nothing to release */ }
        resolve(answer);
      };
      const timer = setTimeout(() => done(unknown), 4000);
      probe.preload = 'metadata';
      probe.muted = true;
      probe.addEventListener('loadedmetadata', () => done({
        durationSeconds: Number.isFinite(probe.duration) ? Math.round(probe.duration * 1000) / 1000 : 0,
        hasVideo: probe.videoWidth > 0,
      }));
      probe.addEventListener('error', () => done(unknown));
      probe.src = src;
    });
  }

  async function writeKeptTranscription(result, identity, reported) {
    const transcript = htmlToJSON(result.html);
    if (!transcript.words || transcript.words.length === 0) throw new Error('the result holds no timed words');
    let file = identity.file;
    const linkUrl = file === null && isLinkUrl(identity.playerSrc) ? identity.playerSrc : null;
    if (file === null && linkUrl === null) {
      // local media never captured as a File: take it from its blob: address
      const blob = await (await fetch(identity.playerSrc)).blob();
      const ext = (blob.type.split('/')[1] || 'bin').split(';')[0];
      file = new File([blob], 'media.' + ext, { type: blob.type });
    }
    const own = file !== null ? URL.createObjectURL(file) : null;
    let measured;
    try {
      measured = await probeMedia(own !== null ? own : linkUrl);
    } finally {
      if (own !== null) URL.revokeObjectURL(own);
    }
    const safeName = file !== null ? sanitizeMediaFilename(file.name) : '';
    const media = file !== null
      ? { kind: 'original', path: MEDIA_DIR + safeName, url: null, filename: safeName,
        mimeType: file.type || '', durationSeconds: measured.durationSeconds, sizeBytes: file.size, hasVideo: measured.hasVideo }
      : { kind: 'link', path: null, url: linkUrl, filename: mediaDisplayName2(linkUrl) || '',
        mimeType: '', durationSeconds: measured.durationSeconds, sizeBytes: 0, hasVideo: measured.hasVideo };
    // the app-wide settings come from the editor; everything that describes
    // a PROJECT is this transcription's own, never the open project's
    const base = gather();
    const now = nowIso();
    const language = reported !== null ? reported.language : '';
    const state = Object.assign({}, base, {
      envelope: null,
      created: now,
      modified: now,
      media,
      options: Object.assign({}, base.options, { captionSpeakers: [] }),
      texts: {
        title: media.filename || identity.name || 'project',
        language: languageTag(language) || language || '',
        summary: typeof result.summary === 'string' ? result.summary.trim() : '',
        topics: Array.isArray(result.topics) ? result.topics.map((t) => String(t).trim()).filter((t) => t.length > 0) : [],
      },
      provenance: reported !== null ? reported.provenance : null,
      hasOriginal: true,
      transcript,
      html: projectTranscriptHtml(transcript, result.html),
    });
    const project = buildProjectJson(state);
    const valid = validateProjectJson(project);
    if (!valid.ok) throw new Error('the new project failed validation: ' + valid.errors.map((e) => e.code).join(', '));
    const id = newProjectId();
    try {
      const dir = await getProjectDir(id, true);
      await writeFileTo(dir, ENTRY.original, originJsonOf(transcript));
      if (file !== null) {
        const mediaDir = await getMediaDir(id, true);
        await writeFileTo(mediaDir, safeName, file);
        const written = (await (await mediaDir.getFileHandle(safeName)).getFile()).size;
        if (written !== file.size) throw new Error('media write incomplete: ' + written + ' of ' + file.size + ' bytes');
      }
      await writeFileTo(dir, SAVED_FILE, JSON.stringify({
        json: serializeProjectJson(project),
        html: state.html,
        captionsVtt: null, // made from the transcript when the project is opened
      }));
      await touchLibraryEntry(id, state, { saved: true, active: false });
    } catch (e) {
      await deleteProjectDir(id); // best-effort: an orphan beats a half-written project
      throw e;
    }
    return { id, name: state.texts.title };
  }

  // The way out when the write fails (storage full, say): the result must not
  // be lost, so it lands on screen after all — once the open project's edits
  // are safely in its draft, which the old path never waited for.
  async function landKeptTranscriptionOnScreen(result, identity) {
    await flushPendingDraft();
    pendingIdentity = identity; // the birth restores the transcription's media from it
    const t = document.getElementById('hypertranscript');
    if (t === null) return;
    const summaryEl = document.getElementById('summary');
    const topicsEl = document.getElementById('topics');
    if (summaryEl !== null && typeof result.summary === 'string') summaryEl.textContent = result.summary;
    if (topicsEl !== null && Array.isArray(result.topics)) topicsEl.textContent = result.topics.join(', ');
    t.innerHTML = result.html;
    document.dispatchEvent(new CustomEvent('hyperaudioInit'));
    document.dispatchEvent(new CustomEvent('hyperaudioGenerateCaptionsFromTranscript'));
  }

  // Says a transcript made off screen is ready. It stays until it is closed,
  // or until its project is opened, which is the news having arrived.
  let readyNotice = null; // { el, id }
  function closeReadyNotice() {
    if (readyNotice === null) return;
    readyNotice.el.remove();
    readyNotice = null;
  }
  function showReadyNotice(kept) {
    closeReadyNotice();
    const el = document.createElement('div');
    el.id = 'transcript-ready-notice';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    const text = document.createElement('span');
    text.className = 'transcript-ready-text';
    text.textContent = kept.note || ('“' + kept.name + '” transcript is ready');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'transcript-ready-close';
    close.setAttribute('aria-label', 'Close');
    close.title = 'Close';
    close.textContent = '×';
    close.addEventListener('click', closeReadyNotice);
    el.appendChild(text);
    el.appendChild(close);
    document.body.appendChild(el);
    readyNotice = { el, id: kept.id };
  }
  document.addEventListener('hyperaudioLibraryChanged', () => {
    if (readyNotice !== null && session.projectId === readyNotice.id) closeReadyNotice();
  });

  // Retranscribe finishing off screen (#677): the result goes into the
  // project it was started from. Not when that project was edited meanwhile
  // (a draft or a save stamped after the run began): then it is kept as a
  // new project, as any other, and the notice says why. When the project is
  // the one on screen, its edits go to its draft first and the result lands
  // on screen through the same door as a completion there, with the identity
  // still carrying the project it replaces.
  async function replaceKeptTranscription(result, identity, reported) {
    const id = identity.replaceId;
    const entry = (await readLibrary()).projects.find((p) => p.id === id);
    const files = entry !== undefined ? await readProjectFiles(id) : null;
    if (entry === undefined || files === null) return writeKeptTranscription(result, identity, reported);
    const editedSince = async () => {
      const fresh = (await readLibrary()).projects.find((p) => p.id === id);
      return fresh === undefined || Math.max(fresh.lastDraftAt || 0, fresh.lastSavedAt || 0) > identity.startedAt;
    };
    const asNewProject = async () => {
      const kept = await writeKeptTranscription(result, identity, reported);
      kept.note = '“' + entry.name + '” was edited meanwhile, so the new transcript is saved as “' + kept.name + '”';
      return kept;
    };
    if (session.projectId === id) {
      // edits that could not reach the draft are edits all the same
      if ((await flushPendingDraft()) === 'failed' || (await editedSince())) return asNewProject();
      await landKeptTranscriptionOnScreen(result, identity);
      return null; // on screen: no notice to show
    }
    if (await editedSince()) return asNewProject();
    const transcript = htmlToJSON(result.html);
    if (!transcript.words || transcript.words.length === 0) throw new Error('the result holds no timed words');
    const previous = files.project;
    const base = gather();
    const now = nowIso();
    const language = reported !== null ? reported.language : '';
    const state = Object.assign({}, base, {
      envelope: previous,
      created: previous.created || now,
      modified: now,
      media: previous.media,
      // the project's own options, not the open project's
      options: Object.assign({}, previous.options || base.options, { captionSpeakers: [] }),
      texts: {
        title: entry.name || (previous.texts && previous.texts.title) || 'project',
        language: languageTag(language) || language || (previous.texts && previous.texts.language) || '',
        summary: typeof result.summary === 'string' ? result.summary.trim() : '',
        topics: Array.isArray(result.topics) ? result.topics.map((t) => String(t).trim()).filter((t) => t.length > 0) : [],
      },
      provenance: reported !== null ? reported.provenance : null,
      hasOriginal: true,
      transcript,
      html: projectTranscriptHtml(transcript, result.html),
    });
    const project = buildProjectJson(state);
    const valid = validateProjectJson(project);
    if (!valid.ok) throw new Error('the replaced project failed validation: ' + valid.errors.map((e) => e.code).join(', '));
    const dir = await getProjectDir(id, true);
    await writeFileTo(dir, ENTRY.original, originJsonOf(transcript));
    await writeFileTo(dir, SAVED_FILE, JSON.stringify({
      json: serializeProjectJson(project),
      html: state.html,
      captionsVtt: null, // made from the transcript when the project is opened
    }));
    await deleteProjectEntry(id, DRAFT_FILE);
    await touchLibraryEntry(id, state, { saved: true, active: false });
    return { id, name: state.texts.title };
  }

  window.hyperaudioKeepTranscription = function (result) {
    if (!transcriptionInBackground() || !result || typeof result.html !== 'string') return false;
    const identity = pendingIdentity;
    let reported = pendingProvenance;
    if (result.info) {
      try { reported = provenanceOf(result.info, pendingMediaName(identity)); } catch (e) { /* best-effort */ }
    }
    // taken: a second result, or an import's hyperaudioInit, finds nothing here
    pendingIdentity = null;
    pendingProvenance = null;
    const finish = () => {
      if (pendingTranscription !== null) pendingTranscription = null;
      document.documentElement.classList.remove('ha-transcribing');
      notifyLibraryChanged(false);
    };
    const written = identity.replaceId
      ? replaceKeptTranscription(result, identity, reported)
      : writeKeptTranscription(result, identity, reported);
    written.then((kept) => {
      finish();
      if (kept === null) return; // landed on screen
      showReadyNotice(kept);
      document.dispatchEvent(new CustomEvent('hyperaudioTranscriptionKept', { detail: kept }));
    }).catch((e) => {
      console.warn('hyperaudio-save: could not keep the transcription in the background', e);
      finish();
      return landKeptTranscriptionOnScreen(result, identity);
    }).catch((e) => console.warn('hyperaudio-save: landing the transcription failed', e));
    return true;
  };

  // User-initiated content imports (SRT/VTT/JSON) also dispatch
  // hyperaudioInit; a surviving identity from an errored transcription must
  // not hijack THEIR media. The import paths call this before dispatching.
  function clearPendingTranscription() {
    pendingIdentity = null;
    pendingProvenance = null;
    retranscribeTarget = null;
    birthReplaces = null;
    if (pendingTranscription !== null) {
      pendingTranscription = null;
      document.documentElement.classList.remove('ha-transcribing');
      notifyLibraryChanged(false);
    }
  }
  window.clearPendingTranscription = clearPendingTranscription;

  // An engine that only obtains its media AFTER starting (URL modes that
  // download or resolve first) reports the media src once known. The pending
  // identity and (when the pending view owns the screen) the player follow,
  // exactly as if the src had been on the player before setTranscriptBusy(true).
  window.hyperaudioUpdatePendingMediaSrc = function (url) {
    if (pendingIdentity === null) return false;
    // Canonical (percent-encoded, resolved) form — player.src always reads
    // back canonical, and a raw-vs-canonical mismatch means needless media
    // reloads later (identity restore compares against player.src).
    let canon = url || '';
    try { canon = url ? new URL(url, window.location.href).href : ''; } catch (e) { /* keep raw */ }
    pendingIdentity.playerSrc = canon;
    if (pendingTranscription !== null) {
      pendingTranscription.name = mediaDisplayName2(canon) || pendingTranscription.name;
      pendingIdentity.name = pendingTranscription.name;
    }
    const t = document.getElementById('hypertranscript');
    const player = document.getElementById('hyperplayer');
    if (player !== null && canon && t !== null && t.getAttribute('aria-busy') === 'true'
        && player.src !== canon) {
      player.src = canon;
    }
    notifyLibraryChanged(false);
    return true;
  };
  // Name helper for the late-media case: leaf of the reported URL.
  function mediaDisplayName2(url) {
    try {
      const leaf = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      return leaf !== '' ? leaf : null;
    } catch (e) { return null; }
  }

  // Clicking the in-progress row: hand the screen back to the transcription.
  // The current project's pending edits flush to its own draft first; the
  // loader is re-rendered and the engines' progress painting resumes into it.
  // No project owns the screen while watching (projectId null), exactly as
  // during the original loader phase.
  async function switchToPendingTranscription() {
    if (pendingTranscription === null) return false;
    const t = document.getElementById('hypertranscript');
    if (t === null) return false;
    if (t.getAttribute('aria-busy') === 'true') return true; // already watching
    if (!(await flushOrConfirmLeaving())) return false;
    releaseProjectLock();
    session.projectId = null;
    sessionEdited = false;
    updateSaveIndicator();
    suppressCapture = true;
    try {
      t.textContent = '';
      if (pendingTranscription.fragment) {
        t.appendChild(pendingTranscription.fragment); // the SAME nodes, state intact
        pendingTranscription.fragment = null;
      } else {
        t.innerHTML = pendingTranscription.loaderHtml;
      }
      t.setAttribute('aria-busy', 'true');
      t.setAttribute('contenteditable', 'false'); // the loader is not for typing in
      // The transcription's own media on the player too — without this, the
      // pending view kept showing whatever project was on screen before.
      const player = document.getElementById('hyperplayer');
      if (player !== null && pendingIdentity !== null && pendingIdentity.playerSrc
          && player.src !== pendingIdentity.playerSrc) {
        player.src = pendingIdentity.playerSrc;
      }
      // ... and the project we came FROM applied its captions at open; the
      // transcribing media has none yet.
      applyCaptionTrack('', { mode: 'disabled' });
    } finally {
      suppressCapture = false;
    }
    pendingOnScreen = true;
    notifyLibraryChanged(false);
    return true;
  }

  // Leaving a transcription in flight needs no consent any more (#525): the
  // in-progress Recents row shows where it lives, nothing is lost, and the
  // way back is one click. What remains of the old dialog is its cleanup —
  // the busy ATTRIBUTE must not follow us to the next view, and it is
  // cleared directly rather than via setTranscriptBusy, which is the
  // ENGINE's lifecycle signal (the wrapper above reads busy(false) without
  // spans as an engine failure and would drop the in-progress row).
  function leaveTranscriptionView() {
    pendingOnScreen = false; // a project is taking the screen
    const t = document.getElementById('hypertranscript');
    if (t !== null && t.getAttribute('aria-busy') === 'true') {
      // Move the loader's LIVE NODES aside rather than snapshotting HTML: a
      // string copy goes stale the moment the engine repaints (the
      // 'Preparing model' flash was exactly that), and element identity is
      // what the engines' null-guarded '.transcribing-msg' lookups key on —
      // the same nodes coming back means whatever state they carried comes
      // back with them, with nothing to age.
      if (pendingTranscription !== null && t.querySelector('.transcribing-msg') !== null) {
        const fragment = document.createDocumentFragment();
        while (t.firstChild) fragment.appendChild(t.firstChild);
        pendingTranscription.fragment = fragment;
      }
      t.removeAttribute('aria-busy');
      // busy(true) also turned editing OFF, and that must not follow us to
      // the project either: left as-is, every transcript opened while a
      // transcription runs has no caret and takes no edits.
      t.setAttribute('contenteditable', 'true');
    }
    return true;
  }

  async function switchToProject(id) {
    if (!opfsAvailable) return false;
    if (id === session.projectId) {
      // Normally a no-op — but mid-transcription the SCREEN holds the loader
      // while the session still points at this project (no birth has happened
      // yet), and the no-op stranded the user staring at it with no way back
      // (#525). When busy, fall through and re-apply the project from disk.
      const t = document.getElementById('hypertranscript');
      if (t === null || t.getAttribute('aria-busy') !== 'true') return true;
    }
    leaveTranscriptionView();
    captureResumePosition(); // where you are in the OUTGOING project (#587)
    const files = await readProjectFiles(id);
    if (files === null) return false;
    if (!(await flushOrConfirmLeaving())) return false;
    releaseProjectLock();
    suppressCapture = true;
    try {
      applyProjectFiles(id, files);
    } finally {
      suppressCapture = false;
    }
    restoreResumePosition(id); // your place in the INCOMING one (#587)
    await acquireProjectLock(id);
    const lib = await readLibrary();
    const entry = lib.projects.find((p) => p.id === id);
    sessionEdited = entry !== undefined ? isEntryDirty(entry) : files.fromDraft;
    updateSaveIndicator();
    notifyLibraryChanged(false); // active-row highlight moves
    return true;
  }

  /* ---- Library operations the panel calls (#456) ---- */

  // Rewrite texts.title inside a stored state file (draft or saved) so a
  // later switch reads the new name back rather than resurrecting the old.
  async function rewriteStateTitle(dir, filename, name) {
    const text = await readTextFrom(dir, filename);
    if (text === null) return;
    const snapshot = JSON.parse(text);
    const project = JSON.parse(snapshot.json);
    project.texts = Object.assign({}, project.texts, { title: name });
    snapshot.json = serializeProjectJson(project);
    await writeFileTo(dir, filename, JSON.stringify(snapshot));
  }

  // Rename IS the project title Save uses, so it lands everywhere the title
  // lives: the index entry, both stored state files, and — for the current
  // project — the live session.
  // Whether ANOTHER tab holds a project's working-copy lock (#652). The Web
  // Locks registry lists holders by client id without saying which is us, so
  // this tab's own id is learned once, by holding a private lock and reading
  // it back. Comparing ids is what tells a lock this tab is still in the
  // middle of acquiring — a newborn project renamed straight after its birth,
  // as the benchmark does — from a lock a different tab holds. Without Web
  // Locks the answer is no, the same single-tab assumption the lock makes.
  let ownLockClientId = null;
  async function myLockClientId() {
    if (ownLockClientId !== null) return ownLockClientId;
    const probe = 'hyperaudio:self:' + Math.random().toString(36).slice(2);
    let release = null;
    const held = new Promise((r) => { release = r; });
    navigator.locks.request(probe, () => held).catch(() => {});
    try {
      for (let i = 0; i < 20 && ownLockClientId === null; i += 1) {
        const state = await navigator.locks.query();   // the grant is async: poll briefly
        const mine = (state.held || []).find((l) => l.name === probe);
        if (mine !== undefined) ownLockClientId = mine.clientId;
      }
    } catch (e) { /* stays null: treated below as unknowable */ }
    if (release !== null) release();
    return ownLockClientId;
  }
  async function lockedElsewhere(id) {
    if (id === session.projectId && hasProjectLock) return false;
    if (!('locks' in navigator) || typeof navigator.locks.query !== 'function') return false;
    try {
      const me = await myLockClientId();
      const state = await navigator.locks.query();
      return (state.held || []).some((l) => l.name === PROJECT_LOCK_PREFIX + id && (me === null || l.clientId !== me));
    } catch (e) {
      return false;
    }
  }

  async function renameProject(id, newName) {
    const name = String(newName === null || newName === undefined ? '' : newName).trim();
    if (name === '') return;
    // a rename rewrites both stored state files: another tab's working copy
    // is not this tab's to rewrite (#652)
    if (await lockedElsewhere(id)) {
      await projectAlert('This project is being edited in another tab, so it was not renamed. Close the other tab first.');
      return;
    }
    try {
      const dir = await getProjectDir(id, false);
      await rewriteStateTitle(dir, DRAFT_FILE, name);
      await rewriteStateTitle(dir, SAVED_FILE, name);
    } catch (e) {
      console.warn('hyperaudio-save: rename state rewrite failed', e);
    }
    if (id === session.projectId) {
      session.title = name;
      const titleField = document.querySelector('#project-title');
      if (titleField !== null) titleField.value = name;
    }
    await updateLibrary((lib) => {
      const entry = lib.projects.find((p) => p.id === id);
      if (entry !== undefined) entry.name = name;
    });
  }

  async function setProjectStarred(id, starred) {
    await updateLibrary((lib) => {
      const entry = lib.projects.find((p) => p.id === id);
      if (entry !== undefined) entry.starred = starred === true;
    });
  }

  // Duplicate: a new id sharing nothing — both state files, origin and media
  // are copied byte-for-byte. The copy is never the current project and
  // mirrors the source's dirty state (same draft/saved stamps).
  // A strict read for duplication (#655): null means the entry is genuinely
  // absent (NotFoundError); any other failure — permission, I/O, quota —
  // throws. readTextFrom folds every failure into null, which is right for
  // its optional-read callers and wrong here, where "absent" and "could not
  // be read" must be told apart or an unreadable source yields a copy with
  // nothing in it, published as a success.
  async function readTextStrict(dir, name) {
    let handle;
    try {
      handle = await dir.getFileHandle(name);
    } catch (e) {
      if (e && e.name === 'NotFoundError') return null;
      throw e;
    }
    return (await handle.getFile()).text();
  }

  // Duplicate: a new id sharing nothing — both state files, origin and media
  // are copied byte-for-byte, then VALIDATED, and only then published (#655).
  // The copy is never the current project and mirrors the source's dirty
  // state (same draft/saved stamps).
  //
  // Before: every read error was "absent" and every media error was "no
  // media to copy", so a source that could not be read produced a copy with
  // no state, an unreadable media file a copy with no media, and a failed
  // media write a zero-byte file — each with a normal Recents row and a
  // "copy" name, indistinguishable from a good copy. The index entry was
  // published outside the cleanup, and the button ignored the result.
  //
  // Now the directory is staged unindexed, the required contents are read
  // strictly, media is validated against the descriptor — kind "original"
  // needs the referenced file copied whole, and a zero-byte remnant of a
  // failed write does not count; kind "none" and link projects, including an
  // embedder's native links, legitimately store nothing — and the entry is
  // published once, at the end. Failure returns null after cleanup; if the
  // cleanup itself fails, an unindexed orphan directory is left rather than
  // a published copy. Callers get an honest answer to report.
  async function duplicateProject(id) {
    const srcLib = await readLibrary();
    const srcEntry = srcLib.projects.find((p) => p.id === id);
    if (srcEntry === undefined) return null;
    const newId = newProjectId();
    const copyName = (srcEntry.name || 'project') + ' copy';
    try {
      const src = await getProjectDir(id, false);
      const dst = await getProjectDir(newId, true);

      // required document state: at least one of draft/saved, read strictly
      const draftText = await readTextStrict(src, DRAFT_FILE);
      const savedText = await readTextStrict(src, SAVED_FILE);
      if (draftText === null && savedText === null) {
        throw new Error('the project has no readable state to copy');
      }
      const originText = await readTextStrict(src, ENTRY.original);
      if (draftText !== null) await writeFileTo(dst, DRAFT_FILE, draftText);
      if (savedText !== null) await writeFileTo(dst, SAVED_FILE, savedText);
      if (originText !== null) await writeFileTo(dst, ENTRY.original, originText);

      // media, by what the descriptor says the project has
      const snapshot = JSON.parse(draftText !== null ? draftText : savedText);
      const descriptor = (JSON.parse(snapshot.json).media) || { kind: 'none' };
      if (descriptor.kind === 'original') {
        const srcMedia = await src.getDirectoryHandle('media');   // throws NotFoundError: required, absent
        let copied = 0;
        for await (const [name, handle] of srcMedia.entries()) {
          if (handle.kind !== 'file') continue;
          const file = await handle.getFile();
          const dstMedia = await getMediaDir(newId, true);
          await writeFileTo(dstMedia, name, file);
          const written = await (await (await dstMedia.getFileHandle(name)).getFile()).size;
          if (written !== file.size) throw new Error('media copy incomplete: ' + written + ' of ' + file.size + ' bytes');
          copied += 1;
        }
        if (copied === 0) throw new Error('the project says it has media, but its media directory is empty');
      }

      // the copy carries its own title so a later switch doesn't resurrect the old one
      await rewriteStateTitle(dst, DRAFT_FILE, copyName);
      await rewriteStateTitle(dst, SAVED_FILE, copyName);
    } catch (e) {
      console.warn('hyperaudio-save: duplicate failed', e);
      await deleteProjectDir(newId);   // best-effort: an orphan beats a published bad copy
      return null;
    }
    // publish once, and only a validated copy
    const now = Date.now();
    try {
      await updateLibrary((lib) => {
        lib.projects.push(Object.assign({}, srcEntry, {
          id: newId,
          name: copyName,
          starred: false,
          createdAt: now,
          modifiedAt: now,
        }));
      });
    } catch (e) {
      console.warn('hyperaudio-save: duplicate could not be indexed', e);
      await deleteProjectDir(newId);
      return null;
    }
    return newId;
  }

  // Delete removes the directory and the index entry. Deleting the CURRENT
  // project releases the session's claim on it — the caller is expected to
  // put another project on screen, since what stays there owns nothing and
  // autosaves nowhere. Returns { wasCurrent } to say whether that is needed.
  async function deleteProject(id) {
    // deleting a project out from under the tab editing it would take its
    // working copy away mid-session (#652)
    if (await lockedElsewhere(id)) {
      await projectAlert('This project is being edited in another tab, so it was not deleted. Close the other tab first.');
      return { wasCurrent: false, refused: true };
    }
    const wasCurrent = id === session.projectId;
    if (wasCurrent) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
      autosavePending = false;
      await snapshotChain; // let an in-flight write finish before the dir goes
      releaseProjectLock();
      session.projectId = null;
    }
    await deleteProjectDir(id);
    await updateLibrary((lib) => {
      lib.projects = lib.projects.filter((p) => p.id !== id);
    });
    return { wasCurrent };
  }

  // Back to the initial state (#615): every project directory, the index
  // (and with it the intro marker, so the intro is seeded again — the only
  // way back once it has been deleted, #602), the legacy root files and the
  // boot hint. Storage only: the caller owns the reload that puts a fresh
  // page on the emptied origin, and whatever localStorage is its own. The
  // local engines' cached models are downloads, not work, and are not
  // touched. Quiesces the session first, as deleteProject does, so no
  // in-flight draft can land in a directory that is about to go.
  async function resetEverything() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    autosavePending = false;
    await snapshotChain;
    releaseProjectLock();
    session.projectId = null;
    if (opfsAvailable) {
      await deleteRootEntry(WORK_DIR, true);
      await deleteRootEntry(LIBRARY_FILE);
      await deleteRootEntry(APP_STATE_FILE);
    }
    try { localStorage.removeItem('hyperaudioHasProjects'); } catch (e) { /* private mode */ }
  }

  /* ---- Boot (#456): migrate any pre-#456 single-slot working copy, then
     restore the most recently edited project — the index IS the boot hint.
     The single-slot layout (work/snapshot.json + root app-state.json) never
     shipped in a release, so this migration only preserves dev working
     copies; pre-#448 multi-file layouts are older still and are left alone. */

  async function migrateSingleSlotWork() {
    try {
      const work = await getWorkRoot(false);
      const snapshotText = await readTextFrom(work, 'snapshot.json');
      if (snapshotText === null) return;
      const snapshot = JSON.parse(snapshotText);
      const project = JSON.parse(snapshot.json);
      const id = newProjectId();
      const dir = await getProjectDir(id, true);
      // the old slot was autosave state that had (maybe) never been taken out
      // of the browser — land it as a DRAFT, dirty until a real Save
      await writeFileTo(dir, DRAFT_FILE, snapshotText);
      const originalText = await readTextFrom(work, ENTRY.original);
      if (originalText !== null) await writeFileTo(dir, ENTRY.original, originalText);
      await copyMediaTo(work, id);
      let appState = {};
      try {
        const text = await readRootText(APP_STATE_FILE);
        if (text !== null) appState = JSON.parse(text);
      } catch (e) { /* defaults below */ }
      const now = Date.now();
      await updateLibrary((lib) => {
        lib.projects.push({
          id,
          name: (project.texts && project.texts.title) || 'project',
          starred: false,
          createdAt: Date.parse(project.created) || now,
          modifiedAt: appState.lastWorkWriteAt || now,
          lastDraftAt: appState.lastWorkWriteAt || now,
          lastSavedAt: 0,
          media: {
            kind: project.media.kind,
            filename: project.media.filename || '',
            durationSeconds: project.media.durationSeconds || 0,
          },
          summary: (project.texts && project.texts.summary) || '',
          topics: (project.texts && project.texts.topics) || [],
        });
      });
      // the old slot is spent — remove it so this runs exactly once
      await deleteWorkEntry('snapshot.json');
      await deleteWorkEntry(ENTRY.original);
      await deleteWorkEntry('media', { recursive: true });
      await deleteRootEntry(APP_STATE_FILE);
      try { localStorage.removeItem('hyperaudioWorkPresent'); } catch (e) { /* retired hint */ }
    } catch (e) { /* no single-slot layout (the usual case) */ }
  }

  /* The intro is a project like any other (#602) -----------------------------
   * It used to be markup that boot fell back to: a document on screen with no
   * library entry, no directory and session.projectId null — so editing it
   * autosaved nowhere and isDirty() answered false. Seeding it as a real
   * project retires that second case rather than adding a third.
   *
   * Everything comes from the DOCUMENT rather than from constants here: the
   * transcript is whatever #hypertranscript holds, the media is whatever the
   * player points at, and the name is a data attribute beside the transcript.
   * An embedder shipping its own index.html therefore gets its own intro with
   * no API to call — which is what Glider needs, since it ships this file.
   *
   * The media stays a LINK. Recording the player's remote URL costs nothing at
   * first boot, where downloading the intro audio to make the project
   * self-contained would be a poor trade for a document most people replace.
   * ------------------------------------------------------------------------ */
  async function seedIntroProject() {
    const transcriptEl = document.getElementById('hypertranscript');
    if (transcriptEl === null || transcriptEl.querySelector('[data-m]') === null) {
      return false; // a host shipping no intro transcript gets no intro project
    }
    const title = (transcriptEl.getAttribute('data-intro-title') || '').trim();
    if (title === '') return false; // opting out is leaving the attribute off
    try {
      releaseProjectLock();
      session.active = true;
      session.projectId = newProjectId();
      session.created = nowIso();
      session.title = title;
      session.hasOriginal = false;
      session.mediaFile = null;        // link media: there is nothing to embed
      session.mediaFileFromUrl = null;
      session.pendingReconcile = null;
      session.envelope = null;
      sessionEdited = false;           // born clean, as any committed birth is
      identityGeneration += 1;
      await acquireProjectLock(session.projectId);
      await writeOriginOnce(getEditorTranscriptJson());
      await commitInitialState(session.projectId);
      // Announce the document, as the open and import paths do (#793). Undo
      // history took its baseline from the markup while the page was still
      // parsing, and a host that swaps in its own intro before the seed runs
      // would otherwise undo back to the markup's, over the host's media.
      signalDocumentIdentity('intro-seed');
      updateSaveIndicator();
      return true;
    } catch (e) {
      console.warn('hyperaudio-save: seeding the intro project failed', e);
      return false;
    }
  }

  /* Repair of borrowed links (#757). Before 1.3.43 a transcript imported
   * without media was saved as a link to whatever the player held: the intro
   * audio, or the page's own address (an empty URL field put on the player).
   * Such a project plays the wrong media and offers to transcribe it. Every
   * boot looks the index over for links to either address and sets those
   * projects to no media, in their saved state, their draft and the index.
   * The intro project links to the intro audio by right: it is told apart
   * by its transcript, which opens with the intro's own words. A project
   * open in another tab is left for the next boot. Nothing else is touched,
   * and a library with no such link costs one pass over the index.
   * ----------------------------------------------------------------------- */
  const NONE_MEDIA = { kind: 'none', path: null, url: null, filename: '', mimeType: '', durationSeconds: 0, sizeBytes: 0 };

  function sameAddress(a, b) {
    try {
      const x = new URL(a, window.location.href);
      const y = new URL(b, window.location.href);
      const strip = (p) => p.replace(/index\.html$/, '');
      return x.origin === y.origin && strip(x.pathname) === strip(y.pathname);
    } catch (e) { return false; }
  }

  async function repairBorrowedLinks(lib) {
    const player = document.getElementById('hyperplayer');
    const introUrl = player !== null ? (player.getAttribute('src') || '') : '';
    const transcriptEl = document.getElementById('hypertranscript');
    const wordOf = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const introWords = transcriptEl === null ? []
      : [...transcriptEl.querySelectorAll('[data-m]:not(.speaker)')].slice(0, 5).map((el) => wordOf(el.textContent)).filter((w) => w !== '');
    const linksIntro = (url) => introUrl !== '' && sameAddress(url, introUrl);
    const borrowed = lib.projects.filter((entry) => entry.media && entry.media.kind === 'link' && entry.media.url
      && (sameAddress(entry.media.url, window.location.href) || linksIntro(entry.media.url)));
    for (const entry of borrowed) {
      try {
        const files = await readProjectFiles(entry.id);
        if (files === null) continue;
        if (linksIntro(entry.media.url) && introWords.length > 0) {
          // the origin, written once and never edited, is the stable tell; a
          // project without one is judged on its transcript
          let source = files.project.transcript;
          try { if (files.originalText !== null) source = JSON.parse(files.originalText); } catch (e) { /* the transcript then */ }
          const words = ((source && source.words) || []).slice(0, 5).map((w) => wordOf(w.text));
          const matching = introWords.filter((w, i) => words[i] === w).length;
          if (matching >= Math.min(3, introWords.length)) continue; // the intro project itself
        }
        const repair = async () => {
          const dir = await getProjectDir(entry.id, false);
          // Which of the two files is newer decides which one the project
          // opens on (#659), a tie going to the draft, and rewriting must not
          // change that. A draft older than the save is dead already and is
          // dropped. Otherwise the save is rewritten first, the draft after.
          const saved = await fileOrNull(dir, SAVED_FILE);
          const draft = await fileOrNull(dir, DRAFT_FILE);
          const stamped = [];
          if (saved !== null) stamped.push({ name: SAVED_FILE, text: await saved.text() });
          if (draft !== null) {
            if (saved !== null && saved.lastModified > draft.lastModified) await deleteProjectEntry(entry.id, DRAFT_FILE);
            else stamped.push({ name: DRAFT_FILE, text: await draft.text() });
          }
          for (const { name, text } of stamped) {
            const snapshot = JSON.parse(text);
            const project = JSON.parse(snapshot.json);
            project.media = Object.assign({}, NONE_MEDIA);
            snapshot.json = serializeProjectJson(project);
            await writeFileTo(dir, name, JSON.stringify(snapshot));
          }
          await updateLibrary((l) => {
            const e = l.projects.find((p) => p.id === entry.id);
            if (e) e.media = { kind: 'none', filename: '', durationSeconds: 0, hasVideo: null, url: '' };
          });
          console.log('hyperaudio-save: "' + entry.name + '" linked to ' + entry.media.url + ' by mistake (#757), now a project with no media');
        };
        if ('locks' in navigator) {
          await navigator.locks.request(PROJECT_LOCK_PREFIX + entry.id, { ifAvailable: true }, async (lock) => {
            if (lock !== null) await repair(); // held elsewhere: next boot
          });
        } else {
          await repair();
        }
      } catch (e) {
        console.warn('hyperaudio-save: repairing a borrowed link failed', e);
      }
    }
  }

  async function bootLibrary() {
    if (!opfsAvailable) {
      revealTranscript();
      notifyLibraryChanged(false);
      return;
    }
    // The library is the only home of unexported work now — ask the browser
    // not to evict it under storage pressure. Best-effort; a denial changes
    // nothing about how we behave.
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    } catch (e) { /* best-effort */ }
    try {
      await migrateSingleSlotWork();
      const lib = await readLibrary();
      syncProjectsHint(lib); // self-heal a cleared/stale hint (#473)
      await repairBorrowedLinks(lib); // text-only projects saved as links (#757)
      // First run: adopt the document already on screen as a project (#602).
      // Keyed on a marker, not on "is the library empty?" — otherwise deleting
      // the intro would only last until the next reload.
      let seeded = false;
      if (lib.projects.length === 0 && lib.introSeeded !== true) {
        seeded = await seedIntroProject();
        // The marker is set either way: a host with no intro markup should not
        // be asked again on every boot. updateLibrary re-syncs the boot hint
        // and notifies the panel itself.
        await updateLibrary((l) => { l.introSeeded = true; });
      }
      // Most recently ACTIVE first; a corrupt head entry falls through to the
      // next rather than abandoning the boot (nothing to restore for none).
      // Skipped when the intro was just seeded: it IS what is on screen, and
      // returning early here would skip the panel refresh below.
      if (!seeded) {
        for (const entry of sortByLastActive(lib.projects)) {
          if (await switchToProject(entry.id)) break;
        }
      }
    } catch (e) {
      console.warn('hyperaudio-save: boot restore failed, leaving demo', e);
    } finally {
      revealTranscript(); // never leave the anti-flash hide up (#473)
    }
    notifyLibraryChanged(false);
  }

  /* ==========================================================================
   * 5. UI — menu items, hidden input, wiring (self-injected)
   * ======================================================================== */

  let jszipPromise = null;
  function loadJSZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    if (jszipPromise === null) {
      jszipPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'js/vendor/jszip-3.10.1.min.js';
        script.onload = () => resolve(window.JSZip);
        script.onerror = () => { jszipPromise = null; reject(new Error('failed to load JSZip')); };
        document.head.appendChild(script);
      });
    }
    return jszipPromise;
  }

  function injectUi() {
    const dropdown = document.querySelector('#file-dropdown');
    if (dropdown === null) return;
    dropdown.insertAdjacentHTML('beforeend',
      '<hr class="my-2 h-0 border border-t-0 border-solid border-neutral-700 opacity-25 dark:border-neutral-200" />'
      + '');
    // The navbar Save button covers saving (#449, a silent OPFS commit since
    // #456), so the menu carries no Save item. The project items lead their
    // top-level submenus (#470: Import and Export are separate categories);
    // Export Project is the explicit way to take a portable .hyperaudio out
    // of the browser — the only save-ish download.
    const importList = document.querySelector('#file-import-submenu ul');
    if (importList !== null) {
      importList.insertAdjacentHTML('afterbegin',
        '<li><a id="project-open-hyperaudio">Project (.hyperaudio)</a></li>');
    } else {
      dropdown.insertAdjacentHTML('beforeend',
        '<li><a id="project-open-hyperaudio">Project (.hyperaudio)</a></li>');
    }
    const exportList = document.querySelector('#file-export-submenu ul');
    if (exportList !== null) {
      exportList.insertAdjacentHTML('afterbegin',
        '<li><a id="project-export-hyperaudio">Project (.hyperaudio)</a></li>');
    } else {
      dropdown.insertAdjacentHTML('beforeend',
        '<li><a id="project-export-hyperaudio">Project (.hyperaudio)</a></li>');
    }
    document.querySelector('#project-export-hyperaudio').addEventListener('click', () => {
      exportProject().catch((e) => projectAlert('Exporting the project failed: ' + e.message));
    });

    // Navbar Save button (#449), matching the native app's treatment exactly:
    // primary (Save leads the lifecycle cluster Save · Export · NEW — outline
    // belongs to the editing tools), placed before the export button, with a
    // primary-content dot ringed in primary while unsaved changes exist.
    const exportBtn = document.getElementById('export-media-btn');
    const navEnd = exportBtn !== null ? exportBtn.parentElement : document.querySelector('.navbar-end');
    if (navEnd !== null) {
      const saveBtn = document.createElement('button');
      saveBtn.id = 'project-save-btn';
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-square btn-primary relative tooltip';
      saveBtn.setAttribute('data-tip', 'Save project (⌘S)');
      saveBtn.setAttribute('aria-label', 'Save project');
      saveBtn.style.marginRight = '4px';
      saveBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-save" aria-hidden="true"><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/></svg>'
        + '<span id="project-save-dirty-dot" aria-hidden="true"></span>';
      saveBtn.addEventListener('click', () => {
        saveProject().catch((e) => projectAlert('Saving the project failed: ' + e.message));
      });
      if (exportBtn !== null) navEnd.insertBefore(saveBtn, exportBtn);
      else navEnd.appendChild(saveBtn);

    }

    // The read-only indicator: a project another tab is editing can be
    // viewed and played here but not changed (#653), and the disabled
    // controls alone did not say why. A pill pinned to the transcript
    // card's bottom-right corner for as long as the state lasts — the side
    // banner is dismissible, this is not — and clicking it explains the
    // state and the two ways out of it. On the body, like the progress
    // pill: the navbar is a stacking context of its own.
    {
      const badge = document.createElement('button');
      badge.id = 'project-readonly-badge';
      badge.type = 'button';
      badge.className = 'btn btn-sm btn-outline btn-warning tooltip';
      badge.setAttribute('data-tip', 'Why is this read-only?');
      badge.setAttribute('aria-label', 'Read-only: this project is being edited in another tab. Why?');
      badge.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
        + '<span>Read-only</span>';
      badge.hidden = true;
      badge.addEventListener('click', () => { explainReadOnly().catch(() => {}); });
      document.body.appendChild(badge);
      // a host may have locked the editor before the page was built (#910)
      applyReadOnly();
    }

    // ⌘/Ctrl-S — the universal save gesture; capture phase beats the browser's
    // own save-page dialog.
    document.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
          && (event.key === 's' || event.key === 'S')) {
        event.preventDefault();
        saveProject().catch((e) => projectAlert('Saving the project failed: ' + e.message));
      }
    }, true);

    // The quit guard (#449), narrowed by #456: the per-project draft survives
    // closes and reloads, so leaving with unsaved changes loses NOTHING and
    // warning would be a lie. The one true loss case left is a document whose
    // library entry was deleted and lives only on screen — guard that.
    window.addEventListener('beforeunload', (event) => {
      // ...and a document this tab does not own (#653): its edits cannot
      // autosave, so leaving does lose them
      if (session.active && sessionEdited && (session.projectId === null || !opfsAvailable || !hasProjectLock)) {
        event.preventDefault();
        event.returnValue = '';
      }
    });

    // Land the pending draft on the way out (#519): the autosave debounce is
    // 1.5 s and nothing flushed it at teardown, so closing the tab (or
    // switching apps on mobile) dropped the newest keystrokes — the last
    // sentence typed, the part most likely to be noticed missing.
    // visibilitychange→hidden fires on tab/app switches, usually well before
    // a close; pagehide covers iOS Safari, where beforeunload often does not.
    // Neither can await — the flush is INITIATED and in practice lands (both
    // fire earlier in teardown than beforeunload, and OPFS writes are fast at
    // draft sizes). flushPendingDraft is idempotent across the pair firing in
    // one teardown: it clears the timer, writes only when a write is actually
    // pending, and otherwise just awaits the chain — so hide→show→hide and
    // visibilitychange-then-pagehide cannot double-write or race the chain.
    // beforeunload stays what #449/#456 narrowed it to (the genuine-loss
    // warning) — this is about landing the write, not warning.
    const flushOnHide = () => {
      if (session.active && autosavePending) {
        flushPendingDraft().catch((e) => console.warn('hyperaudio-save: hide flush failed', e));
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnHide();
    });
    window.addEventListener('pagehide', flushOnHide);

    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'project-open-input';
    input.accept = FILE_EXTENSION;
    input.style.display = 'none';
    input.title = ''; // #402: suppress the native "No file chosen" tooltip
    input.setAttribute('aria-label', 'Open a .hyperaudio project file');
    document.body.appendChild(input);

    reconcileInput = document.createElement('input');
    reconcileInput.type = 'file';
    reconcileInput.id = 'project-reconcile-input';
    reconcileInput.accept = 'audio/*,video/*';
    reconcileInput.style.display = 'none';
    reconcileInput.title = ''; // #402
    reconcileInput.setAttribute('aria-label', 'Locate the project’s media file');
    document.body.appendChild(reconcileInput);
    reconcileInput.addEventListener('change', () => {
      if (reconcileInput.files.length === 1 && reconcileTarget !== null) {
        attachReconciledMedia(reconcileInput.files[0], reconcileTarget);
        reconcileTarget = null;
      }
    });

    document.querySelector('#project-open-hyperaudio').addEventListener('click', () => {
      input.value = '';
      input.click();
    });
    input.addEventListener('change', () => {
      if (input.files.length === 1) {
        openFromFile(input.files[0]).catch((e) => {
          console.error('hyperaudio-save: open failed', e);
          projectAlert('Opening the project failed: ' + e.message);
        });
      }
    });
  }

  function wireCapture() {
    // The original media File, captured at the existing engine file inputs —
    // no engine code is touched.
    ['#file-input', '#parakeet-file-input', '#deepgram-file', '#assemblyai-file', '#parakeet-hf-file', '#more-languages-file', '#tinyasr-file',
      // the local media chosen beside an imported caption file
      '#srt-file', '#vtt-file', '#deepgram-json-file', '#whisper-json-file']
      .forEach((selector) => {
        const el = document.querySelector(selector);
        if (el === null) return;
        el.addEventListener('change', () => {
          if (el.files && el.files.length === 1) {
            session.mediaFile = el.files[0];
            session.mediaFileFromUrl = null;
          }
        });
      });

    // A file left in a dialog's input from an earlier run fires no change,
    // so the session still held the open project's File when the next run
    // started, and the new project took that project's name and media while
    // the engine sent the file in the input (#809). The input is read again
    // when a transcribe button is pressed: capture phase, so before the
    // engine's own click handler gives the busy signal. A file in the input
    // wins at submit in every engine, so this follows what is being sent.
    document.addEventListener('click', (e) => {
      if (!(e.target instanceof Element)) return;
      const submit = e.target.closest(SUBMIT_LABELS);
      if (submit === null || submit.classList.contains('btn-disabled')) return;
      const form = submit.closest('form');
      const input = form !== null ? form.querySelector('input[type="file"]') : null;
      if (input === null || !input.files || input.files.length !== 1) return;
      if (session.mediaFile === input.files[0]) return;
      session.mediaFile = input.files[0];
      session.mediaFileFromUrl = null;
    }, true);

    // Reconciliation trigger for link projects (§ 7.3): the URL doesn't need
    // CORS to play, so reachability can only be judged by the player itself.
    const playerEl = document.querySelector('#hyperplayer');
    if (playerEl !== null) {
      playerEl.addEventListener('error', () => {
        const desc = session.pendingReconcile;
        if (desc === null || !desc.url || playerEl.src !== desc.url) return;
        session.pendingReconcile = null; // one shot
        offerMediaReconciliation(desc);
      });
    }

    // New transcript (transcribe / JSON / SRT import) → new project + origin.
    document.addEventListener('hyperaudioInit', () => {
      onNewTranscript().catch((e) => console.warn('hyperaudio-save: capture failed', e));
    });

    // Provenance: engines report service/model through setTranscriptionInfo.
    const originalSetInfo = window.setTranscriptionInfo;
    if (typeof originalSetInfo === 'function') {
      window.setTranscriptionInfo = function (info) {
        // finishing off screen (#715): the report describes the transcription,
        // and the session and the details panel describe the open project
        if (transcriptionInBackground()) {
          try { pendingProvenance = provenanceOf(info, pendingMediaName(pendingIdentity)); } catch (e) { /* best-effort */ }
          return undefined;
        }
        try {
          const player = document.querySelector('#hyperplayer');
          const src = player !== null ? player.src : '';
          // the file, or the address, that was transcribed — as it was named
          const named = session.mediaFile !== null && !(isLinkUrl(src) && session.mediaFileFromUrl !== src)
            ? session.mediaFile.name : (isLinkUrl(src) ? src : '');
          const reported = provenanceOf(info, named);
          session.provenance = reported.provenance;
          session.provenanceAt = Date.now();
          // the engine's own code first — it is the DETECTED language when
          // the picker said "auto" — then the picker's label, read as a name
          if (reported.language) session.language = reported.language;
        } catch (e) { /* provenance is best-effort */ }
        return originalSetInfo.apply(this, arguments);
      };
    }

    // Central edit signal (#448), document-level delegation: the caption-mode
    // round trip REPLACES #hypertranscript, so direct element listeners died
    // after one switch and the autosave silently stopped. closest() finds the
    // current incarnation of each editable region.
    const EDIT_SCOPE = '#hypertranscript, #captions-display, #summary, #topics, #project-title';
    document.addEventListener('input', (event) => {
      const t = event.target;
      if (t && t.closest && t.closest(EDIT_SCOPE) !== null) scheduleAutosave();
    }, true);
    // blur doesn't bubble; focusout does — end-of-edit capture for the
    // transcript. Only when an edit is actually pending: the transcript is a
    // contenteditable that takes focus on any click into it (and Chrome
    // restores that focus after an app switch), so an unconditional
    // focusout-marks-dirty turned mere focus traffic — click a word, click
    // away; leave the window, come back, click anything — into a phantom
    // dirty dot. Every real edit fires `input` first, which sets
    // autosavePending; this listener only hastens that flush.
    document.addEventListener('focusout', (event) => {
      const t = event.target;
      if (t && t.closest && t.closest('#hypertranscript') !== null && autosavePending) {
        scheduleAutosave();
      }
    });
    // A strike changes word styles without an input event, so autosave follows
    // the strike itself, whichever way it was made: the toolbar button, the
    // selection bar or ⌘⇧X (#881). The button stands in only without the gateway.
    if (window.transcriptGateway && typeof window.transcriptGateway.onAfterMutate === 'function') {
      window.transcriptGateway.onAfterMutate((transaction) => {
        if (transaction.origin === 'strike' && transaction.error === null) scheduleAutosave();
      });
    } else {
      const strikeBtn = document.querySelector('#strikethrough');
      if (strikeBtn !== null) strikeBtn.addEventListener('click', scheduleAutosave);
    }
    document.addEventListener('hyperaudioGenerateCaptionsFromTranscript', () => {
      // the engine-driven caption pass during project birth is part of the
      // committed v0, not an edit — see birthInProgress
      if (birthInProgress) return;
      scheduleAutosave();
    });
    // Caption edits from the caption editor itself (#505). EDIT_SCOPE already
    // catches TYPING there, because the caption inputs fire a real `input`
    // event — but insert, merge and delete are onclick handlers that rewrite
    // the caption list silently, so the project stayed clean over a change
    // that was then lost on close. editor-main announces all four from its one
    // choke point; typing therefore signals twice, which costs nothing (this
    // only sets the flag and restarts the debounce). Same birth guard as
    // above: a caption pass belonging to the committed v0 is not an edit.
    document.addEventListener('hyperaudioCaptionsEdited', () => {
      if (birthInProgress) return;
      scheduleAutosave();
    });
    // Undo/redo (#400): a restore that lands the editor EXACTLY back on the
    // last committed state clears the dirty dot and retires the draft — the
    // project is the save again, so there is nothing to lose. Compared by
    // signature, not by step-counting, so a pending NON-transcript edit
    // (summary, captions, options) keeps the dot on: undo can't revert those,
    // and the project genuinely differs from the save. Restores that DON'T
    // land on the save re-dirty through the synthetic input the history
    // module dispatches, like any other edit.
    let restoreRecheckTimer = null;
    const attemptCleanAfterRestore = () => {
      if (!session.active || savedSignature === null || !sessionEdited) return;
      if (stateSignature() !== savedSignature) return;
      cleanAfterRestore();
    };
    document.addEventListener('hyperaudioTranscriptRestored', () => {
      // Two attempts: now, and once more after the idle reconciliation
      // window. The perf rework (#517) defers caption regeneration to a ~3s
      // idle queue, so a restore that lands the TRANSCRIPT exactly on the
      // saved state can still carry the pre-undo captions on the track when
      // this event fires — the signature legitimately mismatches until the
      // deferred pass catches the track up. The recheck re-runs the same
      // guards fresh: an edit landing meanwhile keeps the dot on.
      clearTimeout(restoreRecheckTimer);
      attemptCleanAfterRestore();
      restoreRecheckTimer = setTimeout(attemptCleanAfterRestore, 3400);
    });
    function cleanAfterRestore() {
      sessionEdited = false;
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
      autosavePending = false;
      updateSaveIndicator();
      // The draft predates the undo and now describes a dirtier state than
      // the screen; left in place it would resurrect as "unsaved edits" on
      // reload. Ride the snapshot chain so a queued draft write can't
      // interleave, and re-check the flag there — an edit that lands while
      // this waits makes the retirement wrong, so it must stand down.
      if (opfsAvailable && hasProjectLock && session.projectId !== null) {
        const id = session.projectId;
        snapshotChain = snapshotChain.then(async () => {
          if (sessionEdited || id !== session.projectId) return;
          const dir = await getProjectDir(id, false);
          await deleteProjectEntry(session.projectId, DRAFT_FILE);
          await updateLibrary((lib) => {
            const entry = lib.projects.find((p) => p.id === id);
            if (entry !== undefined) entry.lastDraftAt = 0;
          });
          notifyLibraryChanged(false);
        }).catch((e) => console.warn('hyperaudio-save: draft retirement failed', e));
      }
    }
    ['#remove-gaps-enabled', '#remove-gaps-threshold', '#remove-gaps-buffer', '#show-speakers', '#show-timecodes']
      .forEach((selector) => {
        const el = document.querySelector(selector);
        if (el !== null) {
          el.addEventListener('change', scheduleAutosave);
          el.addEventListener('input', scheduleAutosave);
        }
      });
  }

  /* --------------------------------------------------------------------------
   * Export progress (#502). Building a container reads the media out of OPFS,
   * may download it over the network, and packs the whole thing into a blob —
   * seconds to minutes on real media, during which the app looked completely
   * inert. The only pre-existing signal was a confirm dialog above 500MB, so
   * an ordinary 100MB interview got nothing at all.
   *
   * A fixed pill rather than a notice in #side-notices: that panel is an
   * off-canvas drawer on the small-screen layout, so a notice there is
   * invisible on exactly the devices where the wait is longest. role=status +
   * aria-live announces each stage without stealing focus.
   * ----------------------------------------------------------------------- */
  let progressEl = null;
  let progressHoldUntil = 0;
  // Operations overlap — an open can still be seeding OPFS when an export
  // starts — and they share one pill. Without ownership the older operation's
  // cleanup wiped the newer one's message (caught by a full-suite run, where
  // a slow open's finally landed mid-export and cleared a held message).
  // beginProgress hands out a token; stale tokens are ignored.
  let progressToken = 0;
  function beginProgress() {
    progressToken += 1;
    return progressToken;
  }

  // holdMs pins a message for a moment against the routine progress stream.
  // Needed because packing fires onUpdate every few milliseconds: a message
  // answering something the USER just did ("still building", after a second
  // click) was overwritten before it could be read — the test caught nothing
  // because it read the text synchronously, which a human cannot do.
  function showProgress(message, holdMs, token) {
    if (typeof document === 'undefined') return;
    if (token !== undefined && token !== progressToken) return; // superseded
    const now = Date.now();
    if (!holdMs && now < progressHoldUntil) return; // a held message is on screen
    if (progressEl === null) {
      progressEl = document.createElement('div');
      progressEl.id = 'project-progress';
      progressEl.setAttribute('role', 'status');
      progressEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(progressEl);
    }
    progressEl.textContent = message;
    progressHoldUntil = holdMs ? now + holdMs : 0;
  }

  function hideProgress(token) {
    if (token !== undefined && token !== progressToken) return; // not ours to clear
    progressHoldUntil = 0;
    if (progressEl !== null) {
      progressEl.remove();
      progressEl = null;
    }
  }

  // A second tab on a project another tab owns is READ-ONLY until it owns it
  // (#653), reversing #450's editable second tab. That was safe when Save
  // produced an independent download; since #456 Save is a shared commit, and
  // an editable non-owner could overwrite the owner's save, could not persist
  // its own edits anywhere, and on promotion autosaved a stale document over
  // the owner's newer one. Viewing removes the need to reconcile two copies.
  //
  // The gate is belt and braces with the write path: this stops the user,
  // the ownership checks in saveProject/autosave stop everything else.
  //
  // A host app that embeds the editor can lock it too, for reasons of its
  // own such as an expired trial (#910), with a message and an action of its
  // own. So read-only is a set of reasons, and on while any is set: the
  // ownership lock comes and goes with the project lock as before, and the
  // host's stays until the host clears it, whatever project is open. Nothing
  // in the editor lifts the host's lock. Save stays available under it, so
  // changes made before the lock are never stranded: only the ownership lock
  // takes Save away, since there another tab owns the saved copy.
  const readOnlyReasons = new Set();   // 'ownership', 'host'
  let readOnly = false;
  let hostLock = null;                 // { message, actionLabel, onAction }
  const SAVE_CONTROL = '#project-save-btn';
  const READ_ONLY_CONTROLS = [
    SAVE_CONTROL, '#strikethrough', '#replace-box', '#replace-actions button',
    '#show-speakers', '#show-timecodes', '#remove-gaps-enabled', '#remove-gaps-threshold',
    '#remove-gaps-buffer', '#regenerate-float-btn',
    // a caption's text and times, and insert, merge and delete — not Play
    // clip, the two cue buttons or the reading-rate badge, which only play
    // or show something and change nothing about the project (#719)
    '#captions-display input', '#captions-display textarea',
    '#captions-display button:not(.play):not(.play-start):not(.play-end):not(.caption-rate)',
  ];
  // Idempotent by construction: it is called from setTranscriptBusy and from
  // every caption-editor rebuild, and an attribute written to the value it
  // already has is still a mutation to the transcript's observers — in the
  // ordinary, single-tab case this must touch nothing at all.
  function applyReadOnly() {
    const t = document.getElementById('hypertranscript');
    if (t !== null && t.getAttribute('aria-busy') !== 'true') {
      const want = String(!readOnly);
      if (t.getAttribute('contenteditable') !== want) t.setAttribute('contenteditable', want);
    }
    READ_ONLY_CONTROLS.forEach((selector) => {
      const gate = readOnly && (selector !== SAVE_CONTROL || readOnlyReasons.has('ownership'));
      document.querySelectorAll(selector).forEach((el) => {
        if (gate) {
          if (el.dataset.readOnlyDisabled === '1') return;   // already gated
          if (el.disabled) return;                          // disabled for its own reasons
          el.dataset.readOnlyDisabled = '1';
          el.disabled = true;
          if (el.tagName === 'LABEL') el.classList.add('btn-disabled');
        } else if (el.dataset.readOnlyDisabled === '1') {
          delete el.dataset.readOnlyDisabled;
          el.disabled = false;
          if (el.tagName === 'LABEL') el.classList.remove('btn-disabled');
        }
      });
    });
    if (document.documentElement.classList.contains('ha-readonly') !== readOnly) {
      document.documentElement.classList.toggle('ha-readonly', readOnly);
    }
    const badge = document.getElementById('project-readonly-badge');
    if (badge !== null) {
      if (badge.hidden === readOnly) badge.hidden = !readOnly;
      // the host's reason is the one to explain while it lasts: closing the
      // other tab would not make this one editable
      const why = hostLock !== null
        ? 'Read-only: ' + hostLock.message
        : 'Read-only: this project is being edited in another tab. Why?';
      if (badge.getAttribute('aria-label') !== why) badge.setAttribute('aria-label', why);
    }
  }
  // What the indicator says when clicked: the state, and the ways out of it.
  function explainReadOnly() {
    if (hostLock !== null) {
      const lock = hostLock;
      const act = typeof lock.onAction === 'function' && lock.actionLabel !== '';
      return projectDialog(lock.message, {
        title: 'Read-only', warning: true,
        confirmLabel: act ? lock.actionLabel : 'OK',
        cancel: act, cancelLabel: 'Close',
      }).then((chosen) => {
        if (chosen === true && act && hostLock === lock) {
          try { lock.onAction(); } catch (e) { console.warn('hyperaudio-save: host lock action failed', e); }
        }
      });
    }
    return projectDialog(
      'This project is open for editing in another tab or window, so this tab can view and play it but not change it. Only one tab edits a project at a time, so two copies can never overwrite each other.'
      + '\n\nTo edit here, close the other tab: this one takes over automatically and shows the latest saved version. Or open a different project from Recents — the limit is per project, not per tab.',
      { title: 'Read-only', warning: true, cancelButton: false, confirmLabel: 'OK' });
  }
  function setReason(reason, on) {
    if (on === true) readOnlyReasons.add(reason);
    else readOnlyReasons.delete(reason);
    readOnly = readOnlyReasons.size > 0;
    applyReadOnly();
  }
  // the ownership lock (#653): set and cleared with the project lock
  function setReadOnly(on) { setReason('ownership', on); }
  // The host's lock (#910). message is plain text, shown when the indicator
  // is clicked; actionLabel and onAction, both optional, put the host's own
  // button in that dialog. Locking again replaces the message. Neither call
  // changes the project or marks it as modified.
  function lockForHost(opts) {
    const o = opts || {};
    const message = typeof o.message === 'string' && o.message.trim() !== ''
      ? o.message.trim() : 'Editing is locked.';
    hostLock = Object.freeze({
      message,
      actionLabel: typeof o.actionLabel === 'string' ? o.actionLabel.trim() : '',
      onAction: typeof o.onAction === 'function' ? o.onAction : null,
    });
    setReason('host', true);
  }
  function unlockForHost() {
    hostLock = null;
    setReason('host', false);
  }
  // the caption editor rebuilds its rows, and the transcript is re-enabled by
  // the loader on its way out: both re-apply the gate
  window.hyperaudioApplyReadOnly = applyReadOnly;

  function showTabGuardBanner() {
    const anchor = document.getElementById('side-notices');
    if (anchor === null) return;
    if (document.getElementById('tab-guard-banner') !== null) return;
    const el = document.createElement('div');
    el.id = 'tab-guard-banner';
    el.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = 'This project is being edited in another tab. You can view and play it here; editing will be available when the other tab releases it, or switch to a different project.';
    // Dismissible per appearance: the condition is real, so no persistence —
    // contesting the same (or another) project later shows it again.
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.textContent = '✕';
    dismiss.addEventListener('click', () => { el.remove(); });
    el.appendChild(text);
    el.appendChild(dismiss);
    anchor.appendChild(el);
  }

  function hideTabGuardBanner() {
    const el = document.getElementById('tab-guard-banner');
    if (el !== null) el.remove();
  }

  // Release the current project's working-copy lock (switching away, new
  // project, delete). Also abandons a queued promotion request — this tab is
  // no longer interested in that project.
  function releaseProjectLock() {
    if (projectLockQueue !== null) {
      projectLockQueue.abort();
      projectLockQueue = null;
    }
    if (projectLockRelease !== null) {
      projectLockRelease();
      projectLockRelease = null;
    }
    hasProjectLock = false;
    hideTabGuardBanner();
    setReadOnly(false);
  }

  // Acquire a project's working-copy lock (#450, per-project since #456).
  // First tab wins; a tab finding the project locked shows the banner, is
  // READ-ONLY (#653), and QUEUES — when the owner closes, crashes or switches
  // away, the waiting tab is promoted. Promotion re-reads the project first:
  // the owner may have saved since this tab loaded it, and becoming editable
  // on the stale copy meant autosaving that copy over the owner's newer one.
  // A read-only tab has no edits of its own to lose in the re-read; if it
  // somehow has (an integration, an older build's edits), those are kept and
  // the re-read is skipped rather than replacing someone's work silently.
  function acquireProjectLock(id) {
    if (!('locks' in navigator)) {
      hasProjectLock = true; // no Web Locks (pre-15.4 Safari): single-tab assumption
      return Promise.resolve(true);
    }
    const lockName = PROJECT_LOCK_PREFIX + id;
    return new Promise((resolve) => {
      navigator.locks.request(lockName, { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve(false);
          return null;
        }
        hasProjectLock = true;
        resolve(true);
        return new Promise((release) => { projectLockRelease = release; });
      }).catch((e) => {
        console.warn('hyperaudio-save: project lock unavailable, assuming single tab', e);
        if (projectLockQueue !== null) { projectLockQueue.abort(); projectLockQueue = null; }
        hasProjectLock = true;
        resolve(true);
      });
    }).then((granted) => {
      if (granted) { setReadOnly(false); return true; }
      showTabGuardBanner();
      setReadOnly(true);
      queuePromotion(id, lockName);
      return false;
    });
  }

  function queuePromotion(id, lockName) {
    projectLockQueue = new AbortController();
    navigator.locks.request(lockName, { signal: projectLockQueue.signal }, async () => {
      projectLockQueue = null;
      if (session.projectId !== id) return null; // switched away as the grant raced the abort
      if (!sessionEdited) {
        const files = await readProjectFiles(id);
        if (session.projectId !== id) return null;
        if (files === null) {
          // could not load the latest state: stay read-only and keep waiting,
          // rather than edit a copy that may be stale
          queuePromotion(id, lockName);
          return null;
        }
        suppressCapture = true;
        try {
          applyProjectFiles(id, files);
        } finally {
          suppressCapture = false;
        }
        const lib = await readLibrary();
        const entry = lib.projects.find((p) => p.id === id);
        sessionEdited = entry !== undefined ? isEntryDirty(entry) : files.fromDraft;
        updateSaveIndicator();
        notifyLibraryChanged(false);
      }
      hasProjectLock = true;
      hideTabGuardBanner();
      setReadOnly(false);
      return new Promise((release) => { projectLockRelease = release; });
    }).catch(() => { /* aborted: switched away before promotion */ });
  }

  flushCaptionPaintOnMediaChange();

  function boot() {
    injectUi();
    wireCapture();
    bootLibrary();
  }

  // (The one-time legacy-storage notice from #451 was removed in 1.0.1 —
  // its wording predated the silent-save model, and the v0.9.1 retrieval
  // path is documented in the release notes. Old localStorage/IndexedDB
  // transcripts remain untouched on the device.)

  // Expose a small public API for other modules / the console.
  window.HyperaudioSave = {
    saveProject,     // silent OPFS commit (⌘S / the navbar button)
    // A host app's lock on editing (#910): lockForHost({ message,
    // actionLabel, onAction }) makes the editor read-only until
    // unlockForHost(). The read-only indicator shows, and clicking it shows
    // the message, with the host's action as a button when given. The user
    // cannot lift it, and playback, search, copy, export and Save still work.
    lockForHost,
    unlockForHost,
    isReadOnly: () => readOnly,
    // why, for a module turning an action away: 'host' while the host's lock
    // lasts, else 'ownership' while another tab owns the project, else null
    readOnlyReason: () => (hostLock !== null ? 'host' : (readOnlyReasons.has('ownership') ? 'ownership' : null)),
    exportProject,   // build + download a portable .hyperaudio
    buildFlattenedProjectBlob, // #455: fresh container around a rendered export (media-export modal)
    // export naming and any future UI read the title through here. With no
    // project open there is no title: the media's name stands in for a
    // PROJECT's missing title, not for a missing project (#563).
    getProjectTitle: () => (session.active ? projectDisplayTitle() : ''),
    // the language the engine reported, or the project file carries ('' when
    // unknown) — caption generation picks its abbreviations by it (#662)
    getProjectLanguage: () => languageTag(session.language),
    // the same reader for an engine's answer: a code in any spelling or a
    // language name becomes a tag, anything else '' (#777)
    languageTag,
    // a host's URL for a chosen media file, or null: the import dialogs ask
    // before making a blob URL
    hostMediaUrl,
    // Transcript provenance (#668, js/tpme.js). The project's provenance as
    // recorded, and the part of it TPME owns: { mediaId, reviewLevel,
    // entries } — an identifier, a judgement, and any chain imported with the
    // transcript. Setting it is an edit like any other.
    getProvenance: () => (session.provenance ? JSON.parse(JSON.stringify(session.provenance)) : null),
    getTpme: () => (session.provenance && session.provenance.tpme
      ? JSON.parse(JSON.stringify(session.provenance.tpme)) : {}),
    setTpme: (patch) => {
      if (!session.active || readOnly) return false;
      const next = Object.assign({}, session.provenance && session.provenance.tpme, patch);
      Object.keys(next).forEach((key) => {
        const v = next[key];
        if (v === '' || v === null || v === undefined || (Array.isArray(v) && v.length === 0)) delete next[key];
      });
      session.provenance = Object.assign({}, session.provenance);
      if (Object.keys(next).length > 0) session.provenance.tpme = next;
      else delete session.provenance.tpme;
      scheduleAutosave();
      return true;
    },
    // the engine's transcript as it first arrived (§ 5), for a NAMED project
    originalTranscriptFor: async (id) => {
      try { return JSON.parse(await readTextFrom(await getProjectDir(id, false), ENTRY.original)); } catch (e) { return null; }
    },
    // the document exports (#467) read the transcript through here: the same
    // speaker-preserving, caption-mode-aware gather the save path uses
    getTranscriptJson: () => getEditorTranscriptJson(),
    loadJSZip, // shared vendored-zip loader (the .docx export packages with it)
    // The live caption track's text, decoded from its data: URL. The
    // Interactive Transcript modal needs the VTT as a FILE, never inlined
    // into the page (#581), and this is where that decode already lives.
    getCaptionsVtt,
    /* The storage surface, shared with the poster module so it does not
     * traverse OPFS on its own (#586). INTERNAL, deliberately: this is not
     * an injection point, and a host wanting its own backend is not served
     * by it yet — that decision waits until one actually needs it. Writes
     * replace atomically; the library index depends on that. */
    storage: Object.freeze({
      projectDir: getProjectDir,
      readText: readTextFrom,
      writeFile: writeFileTo,
      firstMediaFile: firstMediaFileOf,
    }),
    // The project's media as a FRESH File. An object URL made from an OPFS
    // file is a snapshot: once that file is rewritten (any save that re-writes
    // media does), the URL still plays from buffered data but can no longer be
    // read back — which is how the media exporter met "Failed to fetch" on
    // some projects and not others. Callers that need the BYTES ask here
    // rather than re-reading the player's src.
    currentMediaFile: async () => {
      if (session.projectId !== null) {
        const stored = await firstMediaFileOf(session.projectId);
        if (stored !== null) return stored;
      }
      return session.mediaFile;
    },
    // What a media export captures at its start (#656): the stored media of
    // a NAMED project, the File the session holds now, and the full state
    // the flattened container is built from — a copy, so nothing that
    // happens in the editor afterwards reaches it.
    mediaFileFor: firstMediaFileOf,
    sessionMediaFile: () => session.mediaFile,
    captureState: () => structuredClone(gather()),
    openFromFile,
    autosaveNow: writeDraft,
    isDirty,
    opfsAvailable,
    // The one dialog chassis (#451/#506): other modules raise their notices
    // through this rather than growing their own markup — the caption
    // divergence warning (editor-main) is the first outside caller.
    dialog: projectDialog,
    // Settings → Reset (#615): empties storage and leaves the reload to the
    // caller. Destructive by design; the confirmation lives with the button.
    resetEverything,
    // The project library (#456) — everything the side panel
    // (hyperaudio-library.js) needs; re-renders ride the
    // 'hyperaudioLibraryChanged' document event.
    library: {
      list: async () => sortLibraryEntries((await readLibrary()).projects),
      currentId: () => session.projectId,
      ownsCurrent: () => hasProjectLock,
      isEntryDirty,
      open: switchToProject,
      addFlattened: addFlattenedProject,
      available: () => opfsAvailable,
      rename: renameProject,
      setStarred: setProjectStarred,
      duplicate: duplicateProject,
      remove: deleteProject,
      // Retranscribe (#677): the open project's transcript is replaced by the
      // transcription started next, from the dialog the caller then opens.
      // retranscribe(id, { committed: true }) for a caller that starts the
      // engine itself, with no submit button of the editor's (#768)
      retranscribe: armRetranscribe,
      pendingTranscription: pendingTranscriptionInfo,
      openPendingTranscription: switchToPendingTranscription,
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
