/**
 * How long controls that answer an agent ignore the pointer after they appeared or moved by
 * themselves. Without it, a click aimed at what was there a moment ago could approve something
 * unseen. Browsers hold their own permission prompts back the same way.
 */
export const ANSWER_CLICK_DELAY_MS = 500;

/**
 * Drops a press or click that comes too soon after `since`. A press is held too: it would focus
 * a control, and the next key typed would answer.
 */
export function holdPress(event: MouseEvent, since: number): void {
  if (Date.now() - since >= ANSWER_CLICK_DELAY_MS) return;
  event.preventDefault();
  event.stopPropagation();
}
