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

  it('reads a code card from its title, prose and why it matters, without code blocks, links or list marks', () => {
    const text = narrationOf(
      card({
        body: '- Calls `spawn` once, up to `max_retries` times.\n\n```ts\nspawn(cmd);\n```\n1. See [the docs](https://example.com)',
        whyItMatters: 'A second spawn would leak a process',
      }),
    );
    expect(text).toBe(
      'Each task gets its own working copy. Calls spawn once, up to max_retries times. See the docs. A second spawn would leak a process.',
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
