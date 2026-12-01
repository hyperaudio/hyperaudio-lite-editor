# Editing the text, and what it does to the timings

Every word in a transcript has a start time and a length. They let you click a word to move to it, follow the words as they play, cut words from the media and build captions. This page explains how far to trust the timings in what you export, and what each kind of edit, strike out included, does to them.

## How far to trust the timings

How far you can trust a word's timing depends on where the word came from.

| Where the words came from | How each word gets its time | Timings |
| --- | --- | --- |
| A transcription engine: Parakeet, Whisper, More languages, AssemblyAI, Deepgram or the Hugging Face tab's models | the time the engine heard it. Where an engine gives a word a start but no length, the editor gives it a short length, usually less than a third of a second, that fits between the words around it where there's room. | as good as the engine |
| A Deepgram or Whisper JSON file with a time for every word | the engine's own time | as good as the engine |
| A Whisper file with times only for each segment | the segment's time, shared among its words roughly by their number of syllables. Any word with a missing time is filled from the gap around it. | estimates |
| An SRT or VTT file | the caption's time, shared equally among its words. Each word runs on to the next, the last word of a caption ends where the caption does, and the time between captions stays a gap. | estimates |
| A WebVTT file with a time on every word, such as the editor's own WebVTT (Word-level / Karaoke) download | each word's start time, as written | as good as the file |
| A Hyperaudio JSON file or a project (.hyperaudio) | whatever timings it was saved with | as good as where the transcript came from |
| New words added with Corrected text | the silence between the words around them (see Corrected text below) | estimates |
| Words typed or pasted into the transcript | a share of the time of the word they're added to (see What editing does below) | estimates |

A caption file doesn't show pauses within a caption, so the words around a pause are spread across it, and the longer the caption, the further a word's time can be from when it was said.

The downloads don't say which timings are estimates. Settings ▸ Provenance can add a record of the engine and model that made a transcript, and whether a person corrected it. For a Hugging Face transcription, Project info also shows a Timing row when the engine squeezed a stretch of words too close together to have been spoken there.

## Corrected text

Corrected text (in the File menu, or in a project's ⋮ menu in Recents) replaces all of the transcript's words with a corrected version. Each word that matches, or replaces, a word in the transcript keeps that word's time. New words share the silence between the words around them, roughly by their number of syllables. If there's no silence there, they get no length. New words before the first word or after the last get about a quarter of a second each. Words left out of the corrected text are removed, except struck words, which stay where they were. A struck word stays struck if the corrected text has it unchanged. If the text spells it differently, it's no longer struck, so check your strikes afterwards.

## What editing does

| Edit | What happens to the timings |
| --- | --- |
| Correcting a word | It keeps its time. |
| Typing several words in place of one | They share that word's time, roughly by their number of syllables. This happens about a second after you stop typing. |
| Adding words after a word | They usually share that word's time, and it gets shorter to make room. Pasting works the same way, so a pasted paragraph can share the time of a single word. To add a longer passage, add it to the full text and use Corrected text, which puts each new word into the silence where it belongs, if there is one. |
| Deleting the space between two words | They join into one word, timed from the first word's start to the second word's end. |
| Deleting a word | The word and its time leave the transcript, but the sound stays in the media. Playback still plays it and media exports still include it. If Skip gaps between speech is on, a stretch of deleted words longer than the gap setting counts as a gap, and is skipped. |
| Striking out a word, with the toolbar's "Cut from audio and video" button or ⌘⇧X (Ctrl+Shift+X on Windows and Linux) | The word keeps its time, and is cut. Playback skips struck words, and Edited media exports cut them from the sound and the picture. To remove a stretch of sound, strike it out rather than delete it. |
| Splitting or joining paragraphs | No timings change. |
| Find and replace | Each matched word keeps its time. A replacement with more words than the match shares the last word's time among them, and one with fewer words removes the words left over, with their times. |
| Adding a speaker name in square brackets, such as [Maria] | The name has no length of its own, and no word's time changes. |
| Undo and redo | The earlier words come back with their timings. Captions replaced by Corrected text or Regenerate, and changes made in the Captions view, don't come back. |
| Skip gaps between speech | It changes what plays and what an Edited media export includes. The timings themselves stay as they are. |

## Captions

Captions are always in one of two states, following the transcript or your own text, and these actions move them between the two:

```mermaid
flowchart TB
    F(["Following the transcript<br/>rebuilt after each edit, struck words left out"])
    A["Edit a caption in the Captions view,<br/>import an SRT or VTT file,<br/>or use Corrected text with one"]
    O(["Your own text<br/>unchanged by edits and strikes in the transcript"])
    B["Regenerate captions from transcript,<br/>or Corrected text with plain text"]
    F --> A --> O
    O --> B --> F
```

Captions are built from the word timings, and leave struck words out. While you edit the transcript, they follow it. They're rebuilt a few seconds after you stop typing (longer on a long transcript), and straight away when you strike out a word, undo or redo. Find and replace reaches them too.

Once you edit a caption in the Captions view, the captions are your own text. The transcript stays as it was, and the captions no longer follow it, so later edits and strikes in the transcript don't change them. Opening the Captions view then shows a warning, "Captions have been edited", unless you chose Don't tell me again.

Captions imported from an SRT or VTT file, or with Corrected text from an SRT or VTT file, are your own text in the same way. They stay as imported.

Regenerate captions from transcript, a button in the Captions view, rebuilds the captions from the transcript, without struck words, and they follow it again. It replaces any changes made in the Captions view, and any imported captions. Corrected text with plain text does the same.

## Struck words in downloads

Strike out cuts words from playback and from Edited media exports.

These leave struck words out:

- Edited media and Selection exports, with the interactive transcript, captions and new project that come with them (but see the exception for captions below)
- captions built from the transcript, in WebVTT (Captions), SRT (Captions) and WebVTT (Word-level / Karaoke)
- Transcript (.txt)
- Ionosphere (AT Protocol) JSON and Publish to PDS…

These keep struck words, where they can still be read or heard:

- HTML, Markdown (.md) and Word (.docx), shown struck through
- Hyperaudio JSON and the project file (.hyperaudio), marked as struck
- the Interactive Transcript, which shows them struck through and plays the original media, where they can still be heard
- Original media, and Entire media exports, where they can still be heard
- captions you've edited or imported, which keep any word you strike after editing or importing them

When you export Edited media or a Selection with captions you've edited or imported, and include captions, an interactive transcript, a new project or burned-in captions, the editor asks whether to regenerate those captions first. Regenerate and export is the default.

To share a recording with struck words removed, use File ▸ Export ▸ Media, choose Edited media or Selection, and tick what you need under Also download. Publish to PDS puts the transcript where anyone can read it.

## What each download uses

File ▸ Download as:

| Download | Timings from | Struck words |
| --- | --- | --- |
| WebVTT (Captions), SRT (Captions) | the captions | left out of captions built from the transcript, kept in captions you've edited or imported |
| WebVTT (Word-level / Karaoke) | the captions for lines and text, and the word timings for each word where a caption's words match the transcript (otherwise shared roughly by syllables) | as for WebVTT (Captions) |
| HTML | the word timings | shown struck through |
| Interactive Transcript | the word timings, with a captions file that follows the captions | shown struck through, and heard in the original media |
| Original media | – | heard |

File ▸ Export:

| Export | Timings from | Struck words |
| --- | --- | --- |
| Transcript (.txt) | no timings | left out |
| Transcript (.md) | no timings | shown as `~~struck~~` |
| Transcript (.docx) | no timings | struck through |
| Hyperaudio JSON, Project (.hyperaudio) | the word timings | kept, marked as struck |
| Ionosphere (AT Protocol) JSON, Publish to PDS… | the word timings | left out |

File ▸ Export ▸ Media (WAV / MP3 / MP4…) offers three choices. The interactive transcript, captions and new project come only if you tick them under Also download.

| Choice | The media | What comes with it |
| --- | --- | --- |
| Entire media | your file, with struck words still in it (re-timed only if you change the speed) | the captions as they are, and the transcript and new project with struck words still in them (the new project's checkbox says so) |
| Edited media | struck words and skipped gaps cut | the captions, interactive transcript and new project, all re-timed to the shorter media (and to the new speed, if you change it), with struck words left out, except in captions you've edited or imported and chose to export as they are |
| Selection, offered when words are selected | the selected words, with the same cuts as Edited media | the same as Edited media, for the selection |

Burned-in captions take their text and times from the captions, and highlight each word using the word timings where a caption's words match the transcript.

## Getting better timings

You can't yet set a word's time by hand. These features are planned:

- setting a word's start from the playhead ([#852](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/852))
- word timings for imported text and captions, by transcribing the media ([#846](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/846))
- realigning word timings against the audio ([#824](https://github.com/hyperaudio/hyperaudio-lite-editor/issues/824))
