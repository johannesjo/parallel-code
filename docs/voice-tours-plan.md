# Plan: Voice tours

**Status: planned, not started.** Builds on [document-tours-concept.md](document-tours-concept.md)
and [tour-outline.md](tour-outline.md). Goal: a document or plan tour plays like a narrated
presentation, and the reader can ask the guide a question out loud and hear the answer.

## 1. Decisions

Taken with the user (2026-12-03):

- **A natural voice that runs on the machine**, downloaded once. No system voices, no cloud voices.
  Electron 45 found no system voices on Linux in a test (speech-dispatcher with espeak-ng
  installed, also with `--enable-speech-dispatcher`). The test ran inside the agent sandbox, so
  that result is likely but not proven. Linux system voices are robotic at best either way.
- **English only.**
- **Document and plan tours first**: the tour on the page in a document workspace
  (`src/documents/tour/DocTourLayer.tsx`) and in a task (`src/documents/tour/TaskTourDialog.tsx`).
  Card tours (agent, file, change) come later.
- **Hold to talk**: hold a key or the mic button. No hands-free listening.

Taken while planning (each easy to change):

- **Engine: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)** (`sherpa-onnx-node`,
  Apache-2.0, actively maintained). One library speaks (Kokoro) and listens (Moonshine or Whisper).
  It uses N-API, so it needs no rebuild per Electron version. It ships prebuilt for macOS, Windows
  and Linux on x64 and arm64, at 23–35 MB per platform. Its docs name Electron explicitly: buffers
  must be JavaScript-owned (`enableExternalBuffer: false`).
  - Rejected: `kokoro-js` with transformers.js in the renderer. It needs no native module, but it
    was last released in May 2025, is pinned to transformers v3, has no speech recognition, and its
    single-threaded WASM runs slower.
- **Models**: Kokoro English int8 (98 MB) for the voice and Moonshine tiny English (28 MB) for
  listening, about 130 MB in total, fetched in **one download** on the first Play. Fallbacks if the
  spike rules one out: Kitten nano int8 (29 MB) or Piper (20 MB) for the voice, Whisper tiny.en
  (112 MB) for listening.
- **The engine runs in its own background process** (Electron `utilityProcess`). Inference never
  blocks the main process, so terminals and IPC stay responsive, and an engine crash cannot take
  the app down.
- **Model files are hosted on a Parallel Code GitHub release** (tag `voice-models-1`) as `.tar.gz`
  archives. Their SHA-256 hashes are pinned in code, so only known files are ever loaded. Upstream
  ships `.tar.bz2`, which Node cannot unpack without another dependency, and upstream links can
  move.
- **The engine is in the installer; the models are downloaded.** The installer grows by about
  25–35 MB on every platform. Downloading native code at runtime would avoid that, but it raises
  signing and supply-chain problems.
- **Off by default**, behind an "Experimental" setting.
- **Narration scripts are written with the tour**, and only while voice tours are on, so tours
  cost the same as before for everyone else.
- **Narration is always in English**, even for a German document, so Play always works. The
  balloon keeps the document's language.
- **After answering a question, the guide waits.** It does not carry on by itself: Space or →
  continues. That leaves room for a follow-up and needs no timer.
- **Keys**: Space plays and pauses, holding V talks. Neither works while the focus is in a text
  field or on a button.

## 2. What the reader sees

**First Play.** Voice tours are on in Settings. The tour balloon shows a Play button (neutral, no
accent). The first press, before the models are there, shows a line in the balloon: "Voice needs
a one-time download (130 MB)", with **Download** and **Not now**. A progress bar replaces the line
while it downloads; the tour stays usable silently in the meantime. When the download finishes,
narration starts at the current stop.

**Playing.** The voice reads the stop's script while the spotlight sits on its passage. A small
speaking indicator stands where the Play button was; the button turns into Pause, and its space
is reserved so nothing moves. A short pause follows each stop before the tour moves to the next,
so it plays like a presentation. ← and → still move along the stops; narration jumps with them
and goes on playing. Typing in the Ask field pauses. Closing the tour stops the sound at once.

**Asking.** The reader holds V or the mic button beside the Ask field. Narration stops instantly,
and "Listening…" shows in the space reserved for it. On release, the words appear in the Ask field
and are sent through the existing Ask. The guide immediately says a short pre-made line ("Let me
check that"), and the balloon shows the existing working state. When the answer card arrives, its
spoken script is read aloud and the full answer is on screen. The guide then waits: hold V again
for a follow-up (asked on the answer card, as nested answers work today), or press Space or → to
go on with the tour.

**When something goes wrong** (all shown in the balloon's reserved line, never as a modal):

- microphone blocked: "Microphone access is off", plus where to turn it on (on macOS, System
  Settings › Privacy)
- nothing heard, or a press shorter than 0.4 s: "Didn't catch that". Nothing is sent.
- download failed or the check failed: "Download failed", with **Retry**. Nothing half-downloaded
  is kept.
- the engine crashed: "Voice stopped". The next Play restarts the engine. The tour itself is never
  affected.

## 3. How it is built

### Engine process (`electron/voice/`)

- `voice-engine.ts` runs in a `utilityProcess`, bundled like `mcp-server.cjs` (esbuild, CJS). It
  loads sherpa-onnx lazily and answers four messages: `load`, `speak(text, speed)` returning
  `{samples: Float32Array, sampleRate}`, `transcribe(samples16k)` returning text, and `unload`.
- `voice-service.ts` in the main process starts the engine on the first request, restarts it after
  a crash on the next request, and stops it after 2 minutes idle to free its memory.
- IPC (manifest, preload allowlist, `src/lib/ipc.ts`): `voice_status`, `voice_download`
  (progress over a `Channel<T>`), `voice_cancel_download`, `voice_remove`, `voice_speak` and
  `voice_transcribe`. A 10-second clip at 24 kHz is about 1 MB of floats, small enough for
  ordinary IPC.
- Packaging: add `**/sherpa-onnx-*/**` to `asarUnpack`. Check that the macOS build (signed,
  notarized) gets the right arch package; `x64ArchFiles` already handles node-pty the same way.

### Models and download (`electron/voice/models.ts`)

- A fixed list of name, URL, SHA-256 and size. Downloads stream to `userData/voice/<name>.partial`
  and are hashed while streaming. Only a matching hash is unpacked, into a temp folder that is then
  renamed into place. Anything else is deleted. Use the atomic-write helpers where they fit.
- Unpacking `.tar.gz` uses `tar` (already in the dependency tree; it becomes a direct dependency).
  Unpacking must reject absolute paths, `..` and links (`.semgrep/filesystem-safety.yml`).
- **Remove** in Settings deletes the folder. Status is one of `missing`, `downloading`, `ready` or
  `failed`.

### Narration scripts

- The slide card rules in `src/lib/understanding-prompt.ts` gain `"say"` while voice tours are on:
  "two to four short sentences a presenter would say aloud for this card, in English; written for
  the ear: no Markdown, no file paths or code, abbreviations as people say them; do not just read
  out the title". The limit goes in `TOUR_CARD_LIMITS.say` (about 450 characters).
- Answer cards use the same rules, so every answer has a `say` too.
- `TourCard.say` is optional and parsed in `src/lib/understanding-tour.ts`; text over the limit is
  shortened, not rejected. It is kept in the tour tree and saved in `.tour.md` (`src/lib/tour-file.ts`)
  as an optional field, so older files still load.
- A card without `say` (a tour made before voice was on, a saved older tour) is narrated from its
  title and points, joined as sentences.

### Player (`src/voice/create-voice-player.ts`)

- It watches the tour controller (`currentNode`, `asking`, `next`, `ask`), which every tour shares
  (`src/lib/create-understanding-tour.ts`), so card tours can use it later without changes.
- It splits a script into sentences and synthesizes them one at a time: the next sentence while
  the current one plays, and the next stop's first sentence ahead of time. It plays through
  WebAudio.
- A newer change always wins: navigating, asking or closing cancels pending synthesis and stops the
  sound. Nothing queues up.
- Only one player exists app-wide, so a second tour stops the first. Disposing the tour releases
  audio and the microphone.
- Speed is the engine's speed parameter (no pitch shift) and applies from the next sentence.

### Asking by voice (`src/voice/create-push-to-talk.ts`)

- On press: `getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})`. Capture
  runs through an AudioWorklet into 16 kHz mono floats; "Listening…" shows once the stream is
  live. On release, the stream stops (the system microphone light goes off) and the clip goes to
  `voice_transcribe`. The transcript fills the Ask field and goes to `controller.ask` (or to the
  pick's question when a passage is picked).
- The "Let me check that" lines (three variants) are synthesized once the engine loads and played
  from memory, so they start immediately.
- The microphone permission is already granted for audio only (`electron/main.ts`). The macOS
  `NSMicrophoneUsageDescription` text gains "and voice questions in tours".

### Settings

A **Voice tours** section in the AI assist settings: an on/off toggle labelled Experimental,
the model status with size, progress and **Remove**, and speed (0.8×, 1×, 1.2×, 1.5×). Saved like
the other settings in the store.

### Privacy

The microphone is on only while the key or button is held. Audio never leaves the machine; only
the typed-out question goes to the code Q&A provider, as a typed question does today. Transcripts
and narration text stay out of logs. Timings are logged.

## 4. Steps

Each step lands on its own; each check must pass before the next step starts.

0. **Spike (thrown away).** Run sherpa-onnx in a `utilityProcess` in a packaged build on macOS,
   Windows and Linux, using release CI for the builds. → verify: the targets below, measured on a
   mid-range laptop per OS and written into §7, plus the licence check. Stop and rethink if
   packaging fails on any OS.
   - First sound after Play with the model loaded: ≤ 1 s. Including the model load: ≤ 3 s.
   - Speech generated at least twice as fast as it plays (real-time factor ≤ 0.5).
   - A 5-second question transcribed in ≤ 1.5 s.
   - Microphone live within 300 ms of the press.
   - Engine memory ≤ 600 MB while active. Installer growth ≤ 40 MB.
   - Licences allow redistribution, of the models in particular. Older sherpa-onnx builds linked
     espeak-ng (GPL-3.0); the current build files no longer list it. Confirm that nothing GPL is in
     the engine or the model archives.
1. **Engine and download.** Engine process, service, IPC, model download with checks, packaging.
   → verify: unit tests (wrong hash leaves nothing behind, a cancelled download leaves nothing, an
   archive with `..` or a link is refused, a crashed engine reports `failed` and restarts on the
   next request); `electron/preload-allowlist.test.ts`; `npm run check:static`.
2. **Narration scripts.** `say` in prompt, parser, limits, `.tour.md` and the fallback. → verify:
   prompt tests (`say` only while voice tours are on), parse tests (missing or oversized `say`),
   tour-file round trip, an older file without `say` loads.
3. **Player and Play button** on both tour surfaces. → verify: client tests with a fake engine and
   audio output (moves on after each stop, navigating cancels and continues at the new stop, pause
   and resume, closing stops the sound, a second tour stops the first, Space ignored in text fields
   and on buttons); a screenshot of the architecture doc tour playing in the running app.
4. **Asking by voice.** Push to talk, the "Let me check that" lines, the answer read aloud, waiting
   after the answer. → verify: client tests with a fake recorder (a short press sends nothing, the
   transcript reaches `ask`, narration stops on press, the guide waits after answering, microphone
   denied shows the message); a manual test of the macOS permission prompt.
5. **Settings and docs.** Toggle, model status, Remove, speed. Update `docs/features.md`
   (Understanding tours), `docs/document-workspaces.md` (Take a tour) and the status at the top of
   this plan. → verify: `npm run check`, `npm run test:changed`, Prettier on the docs.
6. **Measure the conversation.** Log the time from releasing the key to the first spoken word of
   the answer, on the architecture doc with Claude Code as the provider. → verify: median and worst
   of 10 questions written into §7. If the median is over 8 s, try a faster model for spoken
   answers before calling the feature done.

An opt-in suite (`VOICE_E2E=1`, skipped by default like the PTY suites) runs the real engine
against the downloaded models: it speaks a sentence, transcribes the result, and expects the words
back.

## 5. Risks

1. **The native engine fails to package on one OS** (signed macOS build, Windows, Linux
   AppImage). Medium likelihood; the cost is delay, not user harm. The spike comes before any
   product code for this reason.
2. **Answers feel slow in conversation.** The code Q&A provider takes seconds to a minute.
   Medium likelihood. The instant "Let me check that" line, answers from the document by default
   and step 6's measurement keep it visible; a faster model for spoken answers is the fallback.
3. **Slow computers stutter.** Low to medium. Synthesizing ahead helps, and the smaller voice
   models are the fallback.

Plus 3 minor: licence check (step 0), keeping the model release online, about 30 MB more
installer for every user.

## 6. Out of scope

Card tours (agent, file, change), hands-free listening or talking over the guide, other
languages, cloud voices, a voice picker, word-by-word highlighting, the phone UI.

## 7. Spike results

_To be filled in by step 0._
