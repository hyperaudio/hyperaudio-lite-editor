
# Hyperaudio Lite Editor

A lightweight transcript editor for creating, editing and correcting machine‑generated transcripts — then turning them into captions, edited media and interactive transcripts.

Super Lightweight :snowflake:
Lightning Fast :zap:
Accessible :couple_with_heart:
Installable :computer:
Portable :iphone:

### Try it out!

### :point_right: [Launch the demo (with localStorage, installable as a Progressive Web App)](https://hyperaudio.github.io/hyperaudio-lite-editor/index.html) :point_left:

[<img alt="Hyperaudio Lite Editor — default view" src="docs/images/default-view.png" width="860">](https://hyperaudio.github.io/hyperaudio-lite-editor/index.html)

---

## Features

### Transcribe — locally or in the cloud

Transcribe right in your browser, or through a cloud service with your own key.

- **Local (in‑browser, no key, private):** Parakeet and Whisper run entirely on your machine — the audio never leaves the browser. With Settings ▸ Experimental features on, a More languages tab adds experimental models, including Swecha Gonthuka for Telugu.
- **Experimental TinyASR:** enable Settings ▸ Experimental features, then choose TinyASR in More languages for CPU transcription in all languages and variants offered by the pinned TinyASR catalog, with small cached models, punctuation and word timings. See [the prototype notes](docs/tinyasr-prototype.md).
- **Cloud (bring your own key):** AssemblyAI, Deepgram, and Hugging Face or DeepInfra (Nemotron, Whisper or Qwen) — fast, accurate, with word‑level timing. A DeepInfra key also labels speakers with Nemotron.

Every engine is a converter and a client, and a new one is the same two files: see [Adding a speech-to-text engine](docs/adding-an-stt-engine.md).

<img alt="Transcribe dialog — local engines" src="docs/images/transcribe-dialog-local.png" width="330"> <img alt="Transcribe dialog — cloud engines" src="docs/images/transcribe-dialog-cloud.png" width="330">

<details>
<summary>TinyASR (Experimental features)</summary>

<img alt="Transcribe dialog — experimental TinyASR" src="docs/images/transcribe-dialog-tinyasr.png" width="330">

</details>

### Already have a transcript? Align it

Paste an existing transcript and align it to the media to recover word‑level timings.

<img alt="Align previously transcribed content" src="docs/images/align-previously-transcribed-content.png" width="640">

### Your work lives in a project library

Every transcript is a project: edits autosave continuously, recent projects sit one click away in the sidebar, and each can be renamed, starred, duplicated, exported or deleted from its row menu. Each project exports as a single .hyperaudio file, described in [The .hyperaudio file format](docs/hyperaudio-format.md).

<img alt="The project library in the sidebar" src="docs/images/project-library.png" width="300">

### Edit, correct, search and replace

Edit in the usual way — fix words, add punctuation, split and merge paragraphs. Find and replace across the whole transcript, with the active match highlighted.

<img alt="Search and replace" src="docs/images/search-and-replace.png" width="860">

### Strike out to cut

Strike out words to cut them from playback and from Edited media exports. Struck words stay in the transcript, shown struck through, and in the transcript downloads (HTML, Markdown, Word and Hyperaudio JSON). To share a recording with words removed, export Edited media.

<img alt="Strike out to cut" src="docs/images/strikeout-to-redact.png" width="860">

### Remove silent gaps

Skip silences during playback and in export, with a simple on/off switch and advanced controls for the pause threshold and edge buffers.

<img alt="Gap removal — basic" src="docs/images/gap-removal-basic.png" width="640">


### Caption editor

Switch to the captions view to work through the cues one row at a time: play, In and Out, the two lines of text and the reading rate. The cue that is playing is marked and kept in view, a time can be set from the playhead or nudged from the keyboard, and the row's menu inserts, merges and deletes.

<img alt="Caption editor" src="docs/images/caption-editor.png" width="860">

### Karaoke‑style burned‑in captions

Bake word‑level, read‑along captions straight into the video — spoken words solid, the current word highlighted — TikTok/Reels style.

<img alt="Burned‑in karaoke captions" src="docs/images/burned-in-karaoke-captions.png" width="860">

### Flexible export

Export edited media (WAV / MP3 / MP4 / WebM) with cuts, gap‑skips and playback speed applied; adjust the speed or fit to a target length; and download captions (WebVTT / SRT) or a self‑contained interactive transcript that links your exported media.

<img alt="Flexible export options" src="docs/images/flexible-export.png" width="330"> <img alt="Export with burned‑in captions" src="docs/images/export-with-burned-in-captions.png" width="330">

<img alt="Export and download menu" src="docs/images/export-and-download.png" width="500">

<img alt="Interactive transcript export" src="docs/images/interactive-transcript-export.png" width="520">

### A view that adapts to you

Collapse the video, pop it out picture‑in‑picture, or work on a phone — the layout adapts. Toggle paragraph timecodes on when you need them.

<img alt="Flexible view" src="docs/images/flexible-view.png" width="700">

<img alt="Paragraph timecodes toggled on" src="docs/images/toggle-timecodes.png" width="500">

<img alt="Picture‑in‑picture" src="docs/images/picture-in-picture.png" width="500"> <img alt="Mobile compatible" src="docs/images/mobile-compatible.png" width="300">

---

### Upgrading from 0.9.x

Since v1.0.0 your work lives in a **project library** in the browser: edits autosave continuously, the Save button (⌘S) commits the project silently, and **FILE → Export / Import → Export Project (.hyperaudio)** produces a portable file you can back up, share, or open elsewhere. Transcripts from the old in‑browser Recents are untouched and still on your device. To bring one forward: open it in the previous release, [v0.9.1](https://github.com/hyperaudio/hyperaudio-lite-editor/releases/tag/v0.9.1), export it as JSON, then import that JSON here (FILE → Export / Import) and reload your media file — it becomes a project in the library.

---

### How to Use

Edit in the usual way – add punctuation, create and merge paragraphs etc. Place speaker names in square brackets ie [Maria]. It's recommended that in order to maintain word timings you don't paste large blocks of text. Double-click on words to set the playhead at that point. To see which edits keep word timings, and which downloads keep struck words, read [Editing the text, and what it does to the timings](docs/editing-and-timings.md).

### Lightweight, Performant and Installable

We score very highly on Google Chrome's Lighthouse audit tool.

Created as a Progressive Web App, you can install it on your desktop or mobile home screen.

### Benchmark your device

How long a transcript can *your* device edit comfortably? Add [`?bench=1`](https://hyperaudio.github.io/hyperaudio-lite-editor/index.html?bench=1) to the editor's URL and press **Run**: the built-in benchmark measures typing responsiveness, background processing, undo depth and latency across transcript sizes from a few minutes to several hours of speech — and whether your browser can run local transcription. It runs in its own throwaway "Benchmark" project (your work is untouched), and the results can be copied as Markdown or JSON, or downloaded as a report — ready to paste into an issue.

<img width="360" alt="The benchmark panel: device details, then per-size measurements from 7 minutes (fluid) to 4.5 hours (degraded) of speech" src="images/benchmark-panel.png">

Contributed in [#517](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/517).

### Hosting it yourself

The editor is a folder of static files. Copy it to any web server and it runs.

- **No build.** What is in the repository is what is served: plain HTML, CSS and JavaScript, with the few libraries it uses vendored under `js/vendor/`. There is nothing to compile, bundle or transpile.
- **No stack.** Any static host will do: GitHub Pages (which serves the demo), an S3 bucket, nginx, Apache, Caddy, a CDN, or a folder on a NAS. The editor asks nothing of the server but to serve files.
- **No server-side dependencies.** Transcription runs in the browser (Whisper, Parakeet) or goes straight from the browser to the cloud service with your own key. Projects are stored in the browser. Nothing is uploaded to the host, and there is no database, no back end and no account.

Two things make the difference between "runs" and "everything works":

**1. Serve it over HTTPS** (or from `localhost` while developing). Installing it as an app, keeping projects in the browser's storage, running the local transcription engines on the GPU and working offline all need a secure context. Every static host above provides HTTPS.

**2. Media hosts must allow cross-origin reading.** The editor plays media from any URL, but several features need to *read the file's bytes* rather than just play it, and the browser only allows that when the media's server says so with a CORS header:

- exporting media, captions burned in or not
- transcribing from a URL
- capturing a poster frame for a project in Recents

Without the header the media plays normally but those features report "This media source does not allow cross-origin reading (CORS)". Media loaded from a local file, or served from the same host as the editor, is not affected.

The header is `Access-Control-Allow-Origin`, set on the server that holds the media, and the response should honour `Range` requests, which media hosts normally do. `*` is fine for public media: CORS only gates reading in the browser, which anyone can do by downloading the file. How to set it on the usual hosts:

**S3** — bucket → Permissions → Cross-origin resource sharing:

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedOrigins": ["*"],
    "ExposeHeaders": ["Accept-Ranges", "Content-Length", "Content-Range"],
    "MaxAgeSeconds": 86400
  }
]
```

If CloudFront sits in front of the bucket, its behaviour must also forward the `Origin` header (or use the managed *CORS-With-Preflight* response headers policy), followed by a cache invalidation.

**nginx** — in the `location` that serves the media:

```nginx
add_header Access-Control-Allow-Origin "*" always;
add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS" always;
add_header Access-Control-Expose-Headers "Accept-Ranges, Content-Length, Content-Range" always;
```

**Apache** — in the site config or a `.htaccess` in the media folder (needs `mod_headers`):

```apache
Header set Access-Control-Allow-Origin "*"
Header set Access-Control-Allow-Methods "GET, HEAD, OPTIONS"
Header set Access-Control-Expose-Headers "Accept-Ranges, Content-Length, Content-Range"
```

**Caddy**:

```caddy
header /media/* {
    Access-Control-Allow-Origin "*"
    Access-Control-Allow-Methods "GET, HEAD, OPTIONS"
    Access-Control-Expose-Headers "Accept-Ranges, Content-Length, Content-Range"
}
```

To check, ask for the file the way a browser would and look for the header in the reply:

```sh
curl -sI -H "Origin: https://your-editor-host" https://media-host/clip.mp4 | grep -i access-control
```

**GitHub Pages** already sends `Access-Control-Allow-Origin: *` for everything it serves, so media kept in the same repository as the editor, or in any Pages site, works without configuration.

**Optional: faster local transcription on the CPU.** Parakeet's CPU path (the default in Firefox and Safari) uses one thread unless the page is *cross-origin isolated*, which needs two headers on the editor's own host:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Be aware that `require-corp` also stops the page loading media from any host that does not send a CORS or `Cross-Origin-Resource-Policy` header, so with these headers set, media hosts must have the CORS configuration above. The models and libraries the editor fetches already send it. Leave these headers off unless you control your media hosts. GitHub Pages does not set them, so the demo runs single-threaded on the CPU path.

### Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to get set up, run the tests, and open a pull request. Because the editor is offered under more than one license (see below), contributors sign a short [Contributor License Agreement](./CLA.md) once, via [CLA Assistant](https://cla-assistant.io/).

### Licensing

`Hyperaudio Lite Editor`'s source code is provided under a **dual license model**.

#### Open source license

If you are creating an application under a license compatible with the GNU Affero GPL license v3, you may use `Hyperaudio Lite Editor` for free under the terms of the [AGPL-3.0](./LICENSE). This is the default license for `Hyperaudio Lite Editor`, and it applies to everyone, companies and not-for-profit organisations alike. In short, you may use, change and share the editor freely, and anyone who changes it and runs it for others or passes it on makes their changes available under the same terms.

#### Commercial license

If you'd like to use `Hyperaudio Lite Editor` to develop sites, tools and applications whose source code is kept proprietary, the Commercial License is the appropriate license. To enquire about a `Hyperaudio Lite Editor` Commercial License please contact [mark@hyperaud.io](mailto:mark@hyperaud.io).

The vendored `hyperaudio-lite` player and caption library in `js/` and `css/` are separate projects under the MIT license and keep their own notices.

### Support

Please support The Hyperaudio Project by donating to our [Patreon account](https://patreon.com/hyperaudio).
