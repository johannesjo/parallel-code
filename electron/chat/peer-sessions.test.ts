import { describe, expect, it } from 'vitest';
import { chatTranscript } from './peer-sessions.js';

describe('chatTranscript', () => {
  it('quotes user messages, keeps replies and shows each tool as one line', () => {
    expect(
      chatTranscript({
        requests: [],
        items: [
          { id: '1', kind: 'user', text: 'Fix the login\nand run tests' },
          { id: 't', kind: 'thinking', text: 'The session cookie expires early.' },
          {
            id: '2',
            kind: 'tool',
            text: 'long tool output',
            activity: { type: 'command', label: 'Bash', command: 'npm test', status: 'completed' },
          },
          { id: '3', kind: 'assistant', text: 'Fixed it; tests pass.' },
          {
            id: '4',
            kind: 'shell',
            text: 'On branch main',
            activity: { type: 'command', label: 'git status', status: 'completed' },
          },
          { id: '5', kind: 'assistant', text: '  ' },
        ],
      }),
    ).toBe(
      [
        '> Fix the login\n> and run tests',
        '[npm test: completed]',
        'Fixed it; tests pass.',
        '[git status: completed]\nOn branch main',
      ].join('\n\n'),
    );
  });

  it('ends with what the chat is asking the user, so a peer can suggest the answer', () => {
    expect(
      chatTranscript({
        items: [{ id: '1', kind: 'assistant', text: 'Two ways to do this.' }],
        requests: [
          {
            id: 'q',
            since: 0,
            kind: 'question',
            text: 'Pick an approach',
            questions: [
              {
                id: 'a',
                question: 'Which storage?',
                isSecret: false,
                options: [
                  { label: 'SQLite', description: '' },
                  { label: 'JSON file', description: '' },
                ],
              },
            ],
          },
          { id: 'p', since: 0, kind: 'approval', text: 'rm build/', action: 'Run command' },
        ],
      }),
    ).toBe(
      [
        'Two ways to do this.',
        '[Waiting for the user to answer: Pick an approach]\nWhich storage? (SQLite / JSON file)',
        '[Waiting for the user to approve: Run command]\nrm build/',
      ].join('\n\n'),
    );
  });

  it('ends with the error that stopped the last turn, as a terminal would show it', () => {
    expect(
      chatTranscript({
        items: [{ id: '1', kind: 'assistant', text: 'Starting the migration.' }],
        requests: [],
        error: 'API rate limit reached',
      }),
    ).toBe('Starting the migration.\n\n[Error: API rate limit reached]');
  });
});
