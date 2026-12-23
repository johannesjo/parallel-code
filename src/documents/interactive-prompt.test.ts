import { describe, expect, it } from 'vitest';
import { buildCommentsPrompt } from './interactive-prompt';

describe('buildCommentsPrompt', () => {
  const anchor = {
    path: 'notes.md',
    baseSha: null,
    startLine: 1,
    endLine: 1,
    prefix: '',
    suffix: '',
  };

  it('lists each comment with its passage, numbered, after the request', () => {
    const prompt = buildCommentsPrompt('notes.md', [
      {
        kind: 'note',
        text: 'Too long.',
        anchor: { ...anchor, quote: 'One.\nTwo.', heading: 'Plan' },
      },
      {
        kind: 'question',
        text: 'Is this right?',
        anchor: { ...anchor, quote: 'Three.' },
        answer: { text: 'No.', agentId: 'codex', agentName: 'Codex', answeredAt: '' },
      },
    ]);
    expect(prompt).toBe(
      'Address my 2 comments on this document: edit it where a comment asks for a change, and answer any question here.\n\n' +
        'Document: notes.md\n\n' +
        '1. Comment (under "Plan"):\nToo long.\nOn the passage:\n> One.\n> Two.\n\n' +
        '2. Question:\nIs this right?\nEarlier answer from Codex:\nNo.\nOn the passage:\n> Three.',
    );
  });

  it('speaks of a single comment in the singular', () => {
    const prompt = buildCommentsPrompt('notes.md', [
      { kind: 'note', text: 'Cut.', anchor: { ...anchor, quote: 'One.' } },
    ]);
    expect(prompt.split('\n')[0]).toBe(
      'Address my comment on this document: edit it where a comment asks for a change, and answer any question here.',
    );
  });

  it('drops control characters from comments and passages', () => {
    const prompt = buildCommentsPrompt('notes.md', [
      { kind: 'note', text: 'Fix\u001b[201~', anchor: { ...anchor, quote: 'a\rb' } },
    ]);
    expect(prompt).not.toContain('\u001b');
    expect(prompt).not.toContain('\r');
  });
});
