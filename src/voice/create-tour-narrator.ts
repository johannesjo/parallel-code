import { createEffect, on } from 'solid-js';
import { store } from '../store/store';
import { createAudioOut } from './audio-out';
import {
  createVoicePlayer,
  type VoicePlayer,
  type VoicePlayerOptions,
} from './create-voice-player';
import { downloadVoice, speakText, voiceStatus } from './voice-api';

/** Where a tour's narrator stands: the card on screen, whether it may play, and the way on. */
export type NarratedTour = Pick<VoicePlayerOptions, 'shown' | 'isOnStop' | 'advance'>;

/**
 * The on-device voice narrating a tour, at the reader's speed. It stops when
 * `voiced` turns false, such as voice tours being switched off mid-tour, and
 * with its owner, as every voice player does.
 */
export function createTourNarrator(tour: NarratedTour, voiced: () => boolean): VoicePlayer {
  const player = createVoicePlayer({
    ...tour,
    engine: { status: voiceStatus, download: downloadVoice, speak: speakText },
    out: createAudioOut(),
    speed: () => store.voiceSpeed,
  });
  createEffect(
    on(
      voiced,
      (isOn) => {
        if (!isOn) player.pause();
      },
      { defer: true },
    ),
  );
  return player;
}
