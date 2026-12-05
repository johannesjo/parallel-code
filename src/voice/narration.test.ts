import { describe, expect, it } from 'vitest';
import type { TourCard } from '../lib/understanding-tour';
import { narrationOf, sentencesOf } from './narration';

const card = (extra: Partial<TourCard>): TourCard => ({
  label: 'KEY',
  title: 'Each task gets its own working copy',
  body: '',
  tone: 'neutral',
  refs: [],
  ...extra,
});

describe('narrationOf', () => {
  it('reads the spoken script when the card has one', () => {
    expect(narrationOf(card({ say: 'Every task works alone.', points: ['ignored'] }))).toBe(
      'Every task works alone.',
    );
  });

  it('reads the title and points as plain sentences without one', () => {
    const text = narrationOf(
      card({ points: ['A `git worktree` per task', 'Edits -> no clashes!'] }),
    );
    expect(text).toBe(
      'Each task gets its own working copy. A git worktree per task. Edits leads to no clashes!',
    );
  });
});

describe('sentencesOf', () => {
  it('splits at sentence ends and keeps the marks', () => {
    expect(sentencesOf('One. Two?  Three! Four')).toEqual(['One.', 'Two?', 'Three!', 'Four']);
  });

  it('leaves dotted names whole', () => {
    expect(sentencesOf('It reads main.ts first.')).toEqual(['It reads main.ts first.']);
  });
});
