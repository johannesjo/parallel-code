import { Show, createMemo, type JSX } from 'solid-js';
// The voice line also shows in card tours, which do not load the on-page tour's styles.
import './doc-tour.css';
import { MicIcon, PauseIcon, PlayIcon } from '../../components/icons';
import type { PushToTalk } from '../../voice/create-push-to-talk';
import type { VoiceLine, VoicePlayer } from '../../voice/create-voice-player';

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

/** Play and Pause share one place in the balloon's head, so nothing moves. */
export function PlayButton(props: { voice: VoicePlayer }): JSX.Element {
  const label = () => (props.voice.playing() ? 'Pause narration' : 'Play narration');
  return (
    <button
      type="button"
      class="doc-tour-round is-quiet"
      aria-label={label()}
      title={`${label()} (P)`}
      disabled={!props.voice.canPlay() && !props.voice.playing()}
      onClick={() => props.voice.toggle()}
    >
      {props.voice.playing() ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
    </button>
  );
}

/** A press shorter than this on the mic button is a click: it starts, and the next click sends. */
const TAP_MS = 400;

/**
 * Hold to ask, beside the Ask field. A held press talks until it is let go; a
 * click, or Enter and Space, starts and the next one sends, so nobody has to hold.
 */
export function MicButton(props: { talk: PushToTalk }): JSX.Element {
  let downAt = 0;
  const listening = () => props.talk.listening();
  return (
    <button
      type="button"
      aria-label={listening() ? 'Send spoken question' : 'Ask by voice'}
      title="Ask by voice (hold V)"
      aria-pressed={listening()}
      disabled={!props.talk.canTalk() && !listening()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        downAt = Date.now();
        void props.talk.toggle();
      }}
      onPointerUp={() => {
        if (listening() && Date.now() - downAt >= TAP_MS) void props.talk.release();
      }}
      // Keyboard presses only; a pointer press was handled on the way down.
      onClick={(event) => event.detail === 0 && void props.talk.toggle()}
    >
      <MicIcon size={13} />
    </button>
  );
}

/** One state of the voice line; each kind brings its own words and actions. */
function lineContent(line: VoiceLine, voice: VoicePlayer): JSX.Element {
  switch (line.kind) {
    case 'offer':
    case 'failed':
      return (
        <>
          <span role={line.kind === 'failed' ? 'alert' : undefined}>
            {line.kind === 'failed'
              ? 'Download failed.'
              : `Voice needs a one-time download (${megabytes(line.totalBytes)} MB).`}
          </span>
          <button type="button" class="doc-tour-link" onClick={() => voice.show(null)}>
            Not now
          </button>
          <button
            type="button"
            class="doc-tour-next"
            onClick={() => void voice.download(line.totalBytes)}
          >
            {line.kind === 'failed' ? 'Retry' : 'Download'}
          </button>
        </>
      );
    case 'downloading':
      return (
        <span>
          Downloading the voice… {megabytes(line.bytes)} of {megabytes(line.totalBytes)} MB
        </span>
      );
    case 'message':
      return <span role="status">{line.text}</span>;
  }
}

/**
 * The voice's one line: the download offer, its progress, or a problem. Once it
 * has shown, its room stays for the rest of the tour, so a later message does
 * not push the card down.
 */
export function VoiceLineView(props: { voice: VoicePlayer }): JSX.Element {
  const reserved = createMemo((was: boolean) => was || props.voice.line() !== null, false);
  return (
    <Show when={reserved()}>
      <div class="doc-tour-voice">
        <Show when={props.voice.line()} keyed>
          {(line) => lineContent(line, props.voice)}
        </Show>
      </div>
    </Show>
  );
}
