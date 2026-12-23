# Plan: Voice tours

**Status: steps 1–5 built and tested on Linux (Settings › Q&A and tours › Voice tours, on by default since leaving Experimental); step 6 and the packaged macOS/Windows checks are open.** Builds on [document-tours-concept.md](document-tours-concept.md)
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
  Card tours (agent, file, change) followed with Play, P and auto-advance; the change and file
  tours also ask the model for a spoken script. Asking out loud in card tours comes later.
- **Hold to talk**: hold a key or the mic button. No hands-free listening.

Taken while planning (each easy to change):

- **Engine: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)** (`sherpa-onnx-node` 2.0.3,
  Apache-2.0, actively maintained). One library speaks (Piper voices) and listens (Moonshine). It
  uses N-API, so it needs no rebuild per Electron version. It ships one prebuilt package per
  platform (macOS, Windows and Linux on x64 and arm64), 23–35 MB each. In Electron, buffers must be
  JavaScript-owned (`enableExternalBuffer: false`).
  - Rejected: `kokoro-js` with transformers.js in the renderer. It needs no native module, but it
    was last released in May 2025, is pinned to transformers v3, has no speech recognition, and its
    single-threaded WASM runs slower.
- **Models** (spike, §7): the Piper voice **"Joe"** (63 MB, CC0) for speaking, plus a 6 MB
  pronunciation dictionary, and **Moonshine tiny** (44 MB, MIT) for listening: **about 115 MB in one
  download** on the first Play.
  - Rejected: Kokoro and Kitten sound better but took one to two and a half times as long to speak
    a sentence as to play it, on a fast desktop. Piper's best-known voices (Lessac, Ryan, HFC) are
    licensed for research or non-commercial use only.
- **The engine runs in its own background process** (Electron `utilityProcess`). Inference never
  blocks the main process, so terminals and IPC stay responsive, and an engine crash cannot take
  the app down.
- **Model files are downloaded one by one from their public homes** (Hugging Face at a pinned
  revision; the dictionary from the sherpa-onnx release page). Every file's SHA-256 is pinned in
  code, so only known files are ever loaded. There are no archives to unpack and no release of our
  own to maintain. If a link moves, the download fails safely; mirroring the files is the fallback.
- **The engine is in the installer; the models are downloaded.** The installer grows by about
  25–35 MB on Windows and Linux, and about twice that for the universal macOS build, which needs
  both Mac packages. Downloading native code at runtime would avoid that, but it raises signing and
  supply-chain problems.
- **On by default**, on the Q&A and tours page of Settings (it started off, in the Experimental tab).
  Only an explicit off is saved, so everyone who never touched the switch now has it on.
- **Narration scripts are written with the tour**, and only while voice tours are on, so a tour
  costs the same as before for anyone who turns them off.
- **Narration is always in English**, even for a German document, so Play always works. The
  balloon keeps the document's language.
- **Words the voice doesn't know are rewritten before speaking.** The dictionary silently skips
  unknown words ("renderer", "IPC", "worktrees" in the spike). The engine spells out short
  acronyms, splits joined and camelCase words, and adds a small list of developer words to the
  dictionary. The prompt also asks for scripts written for the ear.
- **After answering a question, the guide waits.** It does not carry on by itself: → continues
  to the next stop. That leaves room for a follow-up and needs no timer.
- **Keys**: P plays and pauses; holding V talks. Both work while the tour balloon has the focus,
  not in a text field. Space is left alone: it presses the focused button (Next, after a click).

## 2. What the reader sees

**First Play.** Voice tours are on in Settings. The tour balloon shows a Play button (neutral, no
accent). The first press, before the models are there, shows a line in the balloon: "Voice needs
a one-time download (114 MB)", with **Download** and **Not now**. Progress replaces the line while
it downloads; the tour stays usable silently in the meantime. When the download finishes,
narration starts at the current stop.

**Playing.** The voice reads the stop's script while the spotlight sits on its passage. The Play
button turns into Pause in the same space, so nothing moves. A short pause follows each stop before
the tour moves to the next, so it plays like a presentation. ← and → still move along the stops;
narration jumps with them and goes on playing. Picking a passage, opening the notes or typing in the
Ask field pauses. At the last stop the voice stops; the tour stays open. Closing the tour, leaving
the document or switching voice tours off stops the sound at once; a dialog such as Settings does
not. A played agent tour (one replayed from a card)
shows no Play button for now. P toggles Play from the keyboard. Play and Pause sit in the balloon's
head; the line below the stop is reserved once it has been shown, so later lines never move the
balloon.

**Asking.** The reader holds V or the mic button beside the Ask field. Narration stops instantly,
and "Listening…" shows in the line reserved for it. On release, the words are sent through the
existing Ask, and the asked-question label shows them. When a passage is picked, the question is
about that passage, as a typed one would be. The guide immediately says a short pre-made line ("Let
me check that"), and the balloon shows the existing working state. When the answer card arrives,
its spoken script is read aloud, but only if the reader is still on the card they asked from (the
same rule that moves them to the answer today). The guide then waits: hold V again for a follow-up,
or press → to go on to the next stop. Screen-reader and keyboard users can click the mic button
once to start and again to send; Escape drops the question.

**When something goes wrong** (all shown in the balloon's reserved line, never as a modal):

- microphone blocked: "Microphone access is off", plus where to turn it on (on macOS, System
  Settings › Privacy)
- nothing heard, or a press shorter than 0.4 s: "Didn't catch that". Nothing is sent.
- download failed or the check failed: "Download failed", with **Retry**. Nothing half-downloaded
  is kept.
- the voice is not downloaded yet when V is pressed: the download offer shows and the microphone
  never turns on, so nobody talks into a voice that cannot listen.
- the engine crashed: "Voice stopped". The next Play restarts the engine. The tour itself is never
  affected.

## 3. How it is built

### Engine process (`electron/voice/`)

- `voice-engine.ts` runs in a `utilityProcess`, straight from the compiled `dist-electron` output
  (no bundling). It loads each model on first use and answers `speak(text, speed)` returning
  `{samples: Float32Array, sampleRate}` and `transcribe(samples)` returning text. Jobs run as they
  arrive rather than in a queue, so a question never waits behind narration. Speech for a stop the
  reader already left still finishes, because sherpa-onnx cannot cancel a job in progress; measured,
  it costs the stop on screen little (§7).
- `voice-service.ts` in the main process starts the engine on the first request, restarts it after
  a crash on the next request, and stops it after 2 minutes idle to free its memory.
- IPC (manifest, preload allowlist, `src/lib/ipc.ts`): `voice_status`, `voice_download`
  (progress over a `Channel<T>`), `voice_cancel_download`, `voice_remove`, `voice_speak` and
  `voice_transcribe`. `invoke()` sends arguments through JSON, which turns typed arrays into plain
  objects, so the question clip goes as base64 16-bit PCM (as dropped images already do). Speech
  comes back by structured clone, which keeps the `Float32Array`. The voice channels go into
  `NEVER_SAFE` in `electron/ipc/trace.ts`, so no clip or text is traced.
- `pronounce.ts` turns text into the voice's phonemes itself (`phonemeCodepoints`), because the
  voice's own dictionary lookup silently skips unknown words: dictionary words first, then word
  endings, joined words ("worktrees" → "work trees") and acronyms ("IPC" → "I P C"), and finally a
  rough sound-it-out, so no word is dropped. It is a pure function given the dictionary, so it is
  unit-tested.
- Packaging: add `**/sherpa-onnx*/**` to `asarUnpack`. The Mac release job installs both darwin
  packages (npm only installs the host's), and `x64ArchFiles` lists the x64 one, as for node-pty.
  The engine entry goes into knip's entries and the dependency-cruiser orphan exceptions.

### Models and download (`electron/voice/models.ts`)

- A fixed list of file name, URL (pinned revision), SHA-256 and size. Each file streams to
  `userData/voice/<name>.partial` through Electron's `net.fetch` (which honours the system proxy)
  and is hashed while streaming. Only a matching hash is renamed into place; anything else is
  deleted. On start, leftover `.partial` files are removed.
- The dictionary is used as downloaded; `pronounce.ts` covers the words it lacks.
- **Remove** in Settings deletes the folder. Status is one of `missing`, `downloading` or `ready`;
  a failed download is reported to the caller that started it, which shows **Retry**.

### Narration scripts

- Narration is decided by reading `store.voiceToursEnabled` where the on-page tour builds its
  requests (no `narrated` option is threaded through). When on, it appends a `say` rule to the on-page tour
  request and to the answer rule: "two to four short sentences a presenter would say aloud for this
  card, always in English even when the cards are not; written for the ear: no Markdown, file paths
  or code, abbreviations as people say them; do not just read out the title". The shared prompt
  builders stay unchanged for other tours.
- The limit goes in `TOUR_CARD_LIMITS.say` (about 450 characters), and `UNDERSTANDING_MAX_OUTPUT_CHARS`
  grows to make room, so replies with scripts are not cut off.
- `TourCard.say` is optional and parsed in `src/lib/understanding-tour.ts`; text over the limit is
  shortened, not rejected. On-page tours are never saved to `.tour.md`, so the tour file is
  unchanged.
- A card without `say` (a tour made before voice was on) is narrated from its title and points,
  joined as sentences.

### Player (`src/voice/create-voice-player.ts`)

- It is created inside `DocTourLayer`, which exists only while the tour is on screen, so leaving
  the page disposes it and stops the sound. Switching voice tours off pauses it and turns the
  microphone off.
- It talks to the tour through a small adapter, not the shared controller directly, because the
  on-page tour has its own state: `shownNode`, `isOnStop` (no pick, notes closed), `advance`
  (`navigate(step + 1)`; from an answer this goes to the next stop, not to a sibling answer) and
  `ask(text)` (about the pick when there is one).
- It splits a script into sentences and synthesizes them one at a time: the next sentence while the
  current one plays. It plays through WebAudio. There is no speech queue: a run token makes every
  newer change win.
- A newer change always wins: navigating, asking or closing stops the sound, and speech still being
  voiced for an earlier stop is dropped when it arrives. Pause remembers the sentence and Play resumes there. Pressing V pauses; the answer is
  read once and the guide then waits on it (Play stays on, so → narrates the next stop).
- The answer is the card the question added: the tour's tree is captured before asking, and only a
  shown card that was not in it is read. A reader who moved elsewhere meanwhile is not read to.
- Speed is the engine's speed parameter (no pitch shift) and applies from the next sentence.

### Asking by voice (`src/voice/create-push-to-talk.ts`)

- On press: `getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}})` and a
  `MediaRecorder`. On release, the stream stops (the system microphone light goes off), and the clip
  is decoded and resampled to 16 kHz mono with an `OfflineAudioContext`. No AudioWorklet is needed,
  so the packaged CSP stays as it is.
- V starts on the balloon; the release is caught on `window`, and losing window focus also stops
  recording, so the microphone never stays on. Key repeats are ignored. A clip stops at 30 s.
- "Listening…" has `role="status"`.
- Before the microphone turns on, the voice's status is checked; when it is not ready, the press
  shows why (the download offer) and records nothing.
- The "Let me check that" lines (three variants) are synthesized on the press, while the reader is
  still talking, cached, and played from memory once the question is sent, so they start at once.
- The mic button: hold to talk, or a short click starts and the next click sends (keyboard
  activation toggles too). Escape drops a question being recorded or worked out; so does moving
  to another stop before the words are worked out, since the question was about the stop left.
- The microphone permission is already granted for audio only (`electron/main.ts`). The macOS
  `NSMicrophoneUsageDescription` text already names spoken questions in tours.

### Settings

A **Voice tours** row under Q&A and tours, saved like `mcpOrchestrationEnabled` (on unless saved
off): an on/off
toggle, the model status with size, **Download** with progress (or **Cancel**), **Remove**, and
speed (0.8×, 1×, 1.2×, 1.5×). With voice tours off, a downloaded voice stays listed so it can be
removed. A download started from a tour's Play shows in Settings as well (polled every second).

### Privacy

The microphone is on only while the key or button is held. Audio never leaves the machine; only
the typed-out question goes to the code Q&A provider, as a typed question does today. Transcripts
and narration text stay out of logs and IPC traces. Step 6 adds timing logs (durations only).

## 4. Steps

Each step lands on its own; each check must pass before the next step starts.

0. **Spike (thrown away).** Done on Linux, results in §7. Still open: a packaged, signed build on
   macOS (universal) and Windows. Release CI publishes on every `v*` tag, so this needs a manual
   build with `--publish never` on a Mac and a Windows machine.
1. **Engine and download.** Engine process, service, IPC, model download with checks, packaging,
   the speakable-text rewrite. → verify: unit tests (wrong hash leaves nothing behind, a cancelled
   download leaves nothing, a crashed engine reports `failed` and restarts on the next request,
   speakable rewrites); `electron/preload-allowlist.test.ts`; `npm run check:static`.
2. **Narration scripts.** `say` in the prompt when voice tours are on, parser and limits, the fallback. →
   verify: prompt tests (`say` only when voice tours are on), parse tests (missing or oversized `say`).
3. **Player and Play button** on both tour surfaces. → verify: client tests with a fake engine and
   audio output (moves on after each stop, navigating cancels and continues at the new stop, pause
   and resume, a pick pauses, closing stops the sound); a screenshot of the architecture doc tour
   playing in the running app.
4. **Asking by voice.** Push to talk, the "Let me check that" lines, the answer read aloud, waiting
   after the answer. → verify: client tests with a fake recorder (a short press sends nothing, the
   transcript reaches `ask`, narration stops on press, the guide waits after answering, microphone
   denied shows the message, a lost keyup still stops recording); a manual test of the macOS
   permission prompt.
5. **Settings and docs.** Toggle, model status, Remove, speed. Update `docs/features.md`
   (Understanding tours), `docs/document-workspaces.md` (Take a tour) and the status at the top of
   this plan. → verify: `npm run check`, `npm run test:changed`, Prettier on the docs.
6. **Measure the conversation.** Log the time from releasing the key to the first spoken word of
   the answer, on the architecture doc with Claude Code as the provider. → verify: median and worst
   of 10 questions written into §7. If the median is over 8 s, try a faster model for spoken
   answers before calling the feature done.

The real engine was checked by hand against the downloaded models, in the built app and in the
packaged Linux build (§7): it speaks a sentence, transcribes the result and gets the words back. An
opt-in suite (`VOICE_E2E=1`, skipped by default like the PTY suites) that repeats this is a
follow-up.

## 5. Risks

1. **The native engine fails to package on macOS or Windows.** Medium likelihood; the cost is
   delay, not user harm. Linux works in a utilityProcess; a manual packaged build per OS comes
   before release.
2. **Answers feel slow in conversation.** The code Q&A provider takes seconds to a minute.
   Medium likelihood. The instant "Let me check that" line, answers from the document by default
   and step 6's measurement keep it visible; a faster model for spoken answers is the fallback.
3. **The voice sounds plainer than people expect.** Piper is clear but less natural than Kokoro,
   which is too slow on CPU today. Likely, mild. The voice is one entry in the model list, so a
   better voice is a small change once one is fast enough.

Plus 3 minor: an upstream link moving (the download fails safely), slow computers stuttering (RTF
0.2–0.4 leaves headroom), about 30–60 MB more installer for every user.

## 6. Out of scope

Asking out loud in card tours (agent, file, change), hands-free listening or talking over the guide, other
languages, cloud voices, a voice picker, word-by-word highlighting, the phone UI.

## 7. Spike results

Linux, Intel Core Ultra 9 275HX, 2 engine threads, sherpa-onnx-node 2.0.3 (2026-12-03). RTF is
the time to synthesize divided by the length of the speech; under 0.5 is the target. "Heard" is
Moonshine tiny transcribing the synthesized speech, a rough check of clarity.

| Voice (size, licence)               | Load  | RTF       | Heard back                    |
| ----------------------------------- | ----- | --------- | ----------------------------- |
| Kokoro int8 (98 MB, Apache-2.0)     | 2.9 s | 1.6–2.5   | exact                         |
| Kokoro fp32 (304 MB)                | 3.3 s | 1.0–1.8   | –                             |
| Kitten mini v0.8 (64 MB)            | 2.2 s | 1.2       | close                         |
| Piper Lessac (63 MB, research only) | 2.9 s | 0.16–0.21 | exact                         |
| Piper Joe (63 MB, CC0)              | 5.6 s | 0.20–0.39 | exact                         |
| Piper LibriTTS-R (79 MB, CC BY 4.0) | 4.9 s | 0.33–0.47 | close                         |
| Piper Kristin, Norman (PD)          | 4–5 s | 0.19–0.30 | words wrong ("test" for task) |
| Piper Cori (en_GB, CC BY 4.0)       | 10 s  | 0.26–0.63 | words wrong                   |

The later runs (Joe onwards) ran while the machine was busy, so their load times are high.

- **Listening**: Moonshine tiny loads in 0.6–1 s and transcribes a 5-second clip in 0.13–0.66 s.
- **Memory**: about 300 MB for the engine with a Piper voice in a utilityProcess, about 540 MB with
  Moonshine loaded too.
- **Electron**: sherpa-onnx loads and synthesizes in a `utilityProcess` under Electron 45 (load
  3.9 s, one sentence in 0.42 s); the `Float32Array` reaches the main process intact.
- **Unknown words**: the dictionary skips them without a sound. A merged dictionary with extra
  entries works; a second dictionary file is not accepted.
- **Licences**: sherpa-onnx v2 no longer uses espeak-ng (GPL), and the chosen files contain none.
  The Joe voice and its base model are CC0; Moonshine's English models are MIT.
- **Built app (Linux, unpackaged, headless Electron)**: with the models in `userData/voice`, the
  first `voice_speak` of a 3.6 s sentence returns in 1.4–1.6 s including engine start; a voiced
  question resampled to 16 kHz comes back from `voice_transcribe` as "Why does every task get its
  own work tree?" in 0.5–0.7 s. The provider's answer time, still unmeasured (step 6), dominates.
- **Overlapping speech (built app)**: a stop's sentence took 0.10 s alone and 0.27 s while four
  stale sentences were still being voiced; all five transcribed back intact.
- **Packaged Linux build**: the engine starts from inside `app.asar` with its native files
  unpacked, voices a 2.6 s sentence in 0.94 s including start-up, and the transcription returns
  the words.
- **Not yet measured**: macOS and Windows packaged builds, microphone start-up time, a real
  microphone.
