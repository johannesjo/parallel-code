import { isTypingTarget } from '../../lib/tour-keys';
import type { VoicePlayer } from '../../voice/create-voice-player';
import { PauseIcon, PlayIcon } from '../icons';
import { TourIconButton } from './TourIconButton';

/** Play and Pause for a card tour's narration, in one place so nothing moves. */
export function TourPlayButton(props: { voice: VoicePlayer }) {
  const label = () => (props.voice.playing() ? 'Pause narration' : 'Play narration');
  return (
    <TourIconButton
      label={label()}
      tooltip={`${label()} · P`}
      disabled={!props.voice.canPlay() && !props.voice.playing()}
      onClick={() => props.voice.toggle()}
    >
      {props.voice.playing() ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
    </TourIconButton>
  );
}

/** P plays and pauses a card tour's narration; never with a modifier, so shortcuts keep theirs. */
export function isPlayKey(event: KeyboardEvent): boolean {
  return (
    event.key.toLowerCase() === 'p' &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.repeat
  );
}

/** Typing a question pauses the voice, so it does not talk over the reader's thoughts. */
export function pauseToType(event: FocusEvent, voice: VoicePlayer): void {
  if (isTypingTarget(event.target)) voice.pause();
}
