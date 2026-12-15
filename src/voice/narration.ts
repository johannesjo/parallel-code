import { plainMarkdownLine } from '../lib/plain-markdown';
import type { TourCard } from '../lib/understanding-tour';

/** One line of slide text as a spoken sentence: no Markdown marks, arrows said aloud, a full stop. */
function asSentence(text: string): string {
  const plain = text
    // An underscore inside a word belongs to an identifier such as max_retries, so it stays.
    .replace(/[`*#]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '')
    .replace(/\s*->\s*/g, ' leads to ')
    .trim();
  return /[.!?]$/.test(plain) || !plain ? plain : `${plain}.`;
}

/** A code card's Markdown prose as lines to say: code blocks are for the eye, links keep their words. */
function proseLines(markdown: string): string[] {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .split(/\n+/)
    .map(plainMarkdownLine);
}

/**
 * What the voice says for a card: its spoken script, or for a card written
 * before voice tours were on, its title and points, or on a code card its
 * prose and why it matters, read as sentences.
 */
export function narrationOf(card: TourCard): string {
  if (card.say) return card.say;
  const content = card.points?.length
    ? card.points
    : [...proseLines(card.body), card.whyItMatters ?? ''];
  return [card.title, ...content].map(asSentence).filter(Boolean).join(' ');
}

/** Splits a script into sentences, so the next one can be voiced while the current one plays. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}
