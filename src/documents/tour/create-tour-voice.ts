import { store } from '../../store/store';
import { createAudioOut } from '../../voice/audio-out';
import { createVoicePlayer, type VoicePlayer } from '../../voice/create-voice-player';
import { downloadVoice, speakText, voiceStatus } from '../../voice/voice-api';
import type { DocTour } from './create-doc-tour';

/** The voice for a tour on screen; it stops the sound when the tour's owner goes. */
export function createTourVoice(tour: () => DocTour): VoicePlayer {
  const c = () => tour().controller;
  return createVoicePlayer({
    shown: () => c().currentNode(),
    isOnStop: () =>
      Boolean(c().currentNode()) &&
      tour().view() === 'stops' &&
      !tour().pick() &&
      !c().pendingQuestion(),
    // From an answer this goes on to the next stop, not to a sibling answer.
    advance: () => {
      const next = c().step() + 1;
      if (next >= c().tree().length) return false;
      c().navigate(next);
      return true;
    },
    engine: { status: voiceStatus, download: downloadVoice, speak: speakText },
    out: createAudioOut(),
    speed: () => store.voiceSpeed,
  });
}
