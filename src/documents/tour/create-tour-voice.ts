import { findNode } from '../../lib/tour-tree';
import { store } from '../../store/store';
import { createAudioOut } from '../../voice/audio-out';
import { createPushToTalk, type PushToTalk } from '../../voice/create-push-to-talk';
import {
  createVoicePlayer,
  type VoiceLine,
  type VoicePlayer,
} from '../../voice/create-voice-player';
import { createMicrophone } from '../../voice/microphone';
import { downloadVoice, speakText, transcribeClip, voiceStatus } from '../../voice/voice-api';
import type { DocTour } from './create-doc-tour';

/** The key held to ask by voice. */
export const TALK_KEY = 'v';
const MOVED_ON: VoiceLine = { kind: 'message', text: "You moved on, so the question wasn't sent." };

/** The tour's voice: the narrator and the reader's way to ask it something out loud. */
export interface TourVoice {
  player: VoicePlayer;
  talk: PushToTalk;
}

function createPlayer(tour: () => DocTour): VoicePlayer {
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

/**
 * The voice for a tour on screen; it stops the sound and the microphone when the tour's owner goes.
 * `voiced` says whether the tour has a voice now, as its Play and microphone controls do.
 */
export function createTourVoice(tour: () => DocTour, voiced: () => boolean): TourVoice {
  const c = () => tour().controller;
  const player = createPlayer(tour);

  /** Sends what was heard as a typed question would go, and reads the answer it brings. */
  async function askAloud(question: string): Promise<void> {
    const before = c().tree();
    player.acknowledge();
    await (tour().pick() ? tour().askAboutPick(question) : c().ask(question));
    // Only a card the question added is its answer: a reader who moved on stays where they went.
    // Voice switched off while the answer was coming: its card shows, unread.
    const shown = c().currentNode();
    if (shown && !findNode(before, shown.id) && voiced()) player.readAnswer();
  }

  const canTalk = () =>
    Boolean(c().currentNode()) && tour().view() === 'stops' && c().canAsk() && !c().asking();
  // The card a spoken question is about: the one on screen when the key went down.
  let askedOn: string | undefined;

  const talk = createPushToTalk({
    recorder: createMicrophone(),
    transcribe: transcribeClip,
    canTalk,
    onPress: async () => {
      askedOn = c().currentNode()?.id;
      player.pause();
      if (!(await player.readyToListen())) return false;
      player.prepareAck();
      return true;
    },
    onHeard: (question) => {
      // Moved on while the words were worked out: the question was about the card left behind.
      if (c().currentNode()?.id !== askedOn || !canTalk()) return player.show(MOVED_ON);
      void askAloud(question);
    },
    show: player.show,
    key: TALK_KEY,
  });
  return { player, talk };
}
