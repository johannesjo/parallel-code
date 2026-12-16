import type { TourCard } from '../lib/understanding-tour';

/** One line of slide text as a spoken sentence: no Markdown marks, arrows said aloud, a full stop. */
function asSentence(text: string): string {
  const plain = text
    .replace(/[`*_#]/g, '')
    .replace(/\s*->\s*/g, ' leads to ')
    .trim();
  return /[.!?]$/.test(plain) || !plain ? plain : `${plain}.`;
}

/**
 * What the voice says for a card: its spoken script, or for a card written
 * before voice tours were on, its title and points read as sentences.
 */
export function narrationOf(card: TourCard): string {
  if (card.say) return card.say;
  return [card.title, ...(card.points ?? [])].map(asSentence).filter(Boolean).join(' ');
}

/** Splits a script into sentences, so the next one can be voiced while the current one plays. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}
