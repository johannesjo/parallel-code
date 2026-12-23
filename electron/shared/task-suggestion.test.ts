import { describe, expect, it } from 'vitest';
import {
  parseTaskProposalInput,
  parseTaskProposalResult,
  parseTaskSuggestionRequest,
  parseWaitingTaskProposals,
  pruneTaskSuggestions,
  restoreTaskSuggestions,
  TASK_SUGGESTION_LIMITS,
  type TaskSuggestion,
} from './task-suggestion.js';

const input = {
  title: 'Fix stale README badge',
  tldr: 'The badge points at a removed workflow.',
  prompt: 'Update README.md.\n\nDone when the badge renders.',
};

function suggestion(overrides: Partial<TaskSuggestion> = {}): TaskSuggestion {
  return { id: 'suggestion_ab12cd34', createdAt: 1, status: 'pending', ...input, ...overrides };
}

describe('parseTaskSuggestionRequest', () => {
  it('collapses title and tldr to one line but keeps the prompt as written', () => {
    expect(
      parseTaskSuggestionRequest({
        action: 'suggest',
        title: ' Fix stale\n README badge ',
        tldr: input.tldr,
        prompt: `  ${input.prompt}  `,
      }),
    ).toEqual({ action: 'suggest', ...input });
  });

  it('rejects empty or oversized fields with a message the agent can act on', () => {
    expect(() => parseTaskSuggestionRequest({ action: 'suggest', ...input, title: ' ' })).toThrow(
      'title must not be empty',
    );
    expect(() =>
      parseTaskSuggestionRequest({ action: 'suggest', ...input, tldr: 'x'.repeat(401) }),
    ).toThrow('at most 400');
    expect(() =>
      parseTaskSuggestionRequest({
        action: 'suggest',
        ...input,
        prompt: 'é'.repeat(TASK_SUGGESTION_LIMITS.promptBytes / 2 + 1),
      }),
    ).toThrow('bytes');
    expect(() => parseTaskSuggestionRequest({ action: 'other' })).toThrow('action');
  });

  it('rejects text that could hide or reorder what the card shows', () => {
    for (const bad of ['a\u202eb', 'a\u200bb', 'a\x1b[201~b'])
      expect(() =>
        parseTaskSuggestionRequest({ action: 'suggest', ...input, prompt: bad }),
      ).toThrow('control, bidi or other hidden');
    expect(() =>
      parseTaskSuggestionRequest({ action: 'suggest', ...input, title: 'Fix\u2066 it' }),
    ).toThrow('control, bidi or other hidden');
  });

  it('accepts only suggestion ids for a withdraw', () => {
    expect(
      parseTaskSuggestionRequest({ action: 'withdraw', suggestionId: 'suggestion_ab12cd34' }),
    ).toEqual({ action: 'withdraw', suggestionId: 'suggestion_ab12cd34' });
    expect(() =>
      parseTaskSuggestionRequest({ action: 'withdraw', suggestionId: '__proto__' }),
    ).toThrow('suggestionId');
  });
});

describe('restoreTaskSuggestions', () => {
  it('keeps valid entries and drops malformed ones', () => {
    const valid = suggestion();
    const answered = suggestion({
      id: 'suggestion_00000001',
      status: 'started',
      answeredAt: 2,
      startedTaskId: 'task-9',
      tldr: '',
      prompt: '',
    });
    expect(
      restoreTaskSuggestions([
        valid,
        answered,
        { ...valid, id: 'bad' },
        { ...valid, status: 'odd' },
        { ...valid, prompt: '' },
        null,
      ]),
    ).toEqual([valid, answered]);
    expect(restoreTaskSuggestions([{ ...answered, title: '' }])).toBeUndefined();
    expect(restoreTaskSuggestions('nope')).toBeUndefined();
  });
});

describe('pruneTaskSuggestions', () => {
  it('keeps every pending suggestion and only the newest answered ones', () => {
    const answered = Array.from({ length: TASK_SUGGESTION_LIMITS.answered + 3 }, (_, i) =>
      suggestion({
        id: `suggestion_${String(i).padStart(8, '0')}`,
        status: 'dismissed',
        answeredAt: i,
      }),
    );
    const pending = suggestion({ id: 'suggestion_pending0' });
    const kept = pruneTaskSuggestions([pending, ...answered]);
    expect(kept).toHaveLength(TASK_SUGGESTION_LIMITS.answered + 1);
    expect(kept[0]).toBe(pending);
    expect(kept.map((s) => s.answeredAt)).not.toContain(0);
    expect(kept[1]).toMatchObject({ status: 'dismissed', tldr: '', prompt: '' });
    expect(kept[0].prompt).toBe(input.prompt);
  });
});

describe('Project chat proposals', () => {
  it('makes a card from create_task fields, its summary the prompt’s opening', () => {
    const long = `Fix the login flow. ${'Then check every redirect again. '.repeat(20)}`;
    const card = parseTaskProposalInput({ name: ' Fix\n auth ', prompt: `  ${long}  ` });
    expect(card.title).toBe('Fix auth');
    expect(card.prompt).toBe(long.trim());
    expect(card.tldr.startsWith('Fix the login flow. Then check')).toBe(true);
    expect(card.tldr.endsWith('…')).toBe(true);
    expect(card.tldr.length).toBeLessThanOrEqual(240);
    expect(parseTaskProposalInput({ name: 'Fix auth', prompt: 'Short\n\nprompt' }).tldr).toBe(
      'Short prompt',
    );
  });

  it('names create_task’s own fields when it refuses one', () => {
    expect(() => parseTaskProposalInput({ name: 'x'.repeat(81), prompt: 'Do it' })).toThrow(
      'name must be at most 80 characters',
    );
    expect(() => parseTaskProposalInput({ name: 'Fix', prompt: 'Do‮it' })).toThrow(
      'prompt must not contain control',
    );
    expect(() => parseTaskProposalInput({ name: 'Fix', prompt: 'Do it', card: ' ' })).toThrow(
      'card must not be empty',
    );
  });

  it('keeps the plan card a proposal starts from, through saving too', () => {
    expect(parseTaskProposalInput({ name: 'Fix', prompt: 'Do it', card: ' Login  flow ' })).toEqual(
      { title: 'Fix', tldr: 'Do it', prompt: 'Do it', card: 'Login flow' },
    );
    expect(parseTaskProposalInput({ name: 'Fix', prompt: 'Do it' })).not.toHaveProperty('card');
    const proposal = suggestion({ requestId: 'plan-1', card: 'Login flow' });
    expect(restoreTaskSuggestions([proposal])).toEqual([proposal]);
    expect(
      restoreTaskSuggestions([{ ...proposal, card: 'x'.repeat(201) }])?.[0],
    ).not.toHaveProperty('card');
  });

  it('keeps the other project a proposal starts in through saving, and drops a card whose project is not an id', () => {
    const proposal = suggestion({ requestId: 'plan-1', projectId: 'p2' });
    expect(restoreTaskSuggestions([proposal])).toEqual([proposal]);
    // Without its project the card would start in Project chat's own.
    expect(restoreTaskSuggestions([{ ...proposal, projectId: '../x' }])).toBeUndefined();
    expect(restoreTaskSuggestions([{ ...proposal, projectId: 7 }])).toBeUndefined();
  });

  it('keeps a proposal’s request id through saving, and drops one that is not an id', () => {
    const proposal = suggestion({ requestId: 'plan-1' });
    expect(restoreTaskSuggestions([proposal])).toEqual([proposal]);
    expect(restoreTaskSuggestions([{ ...proposal, requestId: '../x' }])).toEqual([suggestion()]);
    const answered = pruneTaskSuggestions([
      { ...proposal, status: 'started', answeredAt: 2, startedTaskId: 't1' },
    ]);
    expect(answered[0]).toMatchObject({ requestId: 'plan-1', prompt: '' });
    expect(restoreTaskSuggestions(answered)?.[0].requestId).toBe('plan-1');
  });

  it('keeps a task’s place in line through saving, for Project chat’s waiting tasks alone', () => {
    const queued = suggestion({ requestId: 'plan-1', queuedAt: 7 });
    expect(restoreTaskSuggestions([queued])).toEqual([queued]);
    // What cannot be placed in line waits for the user instead of starting by itself.
    for (const queuedAt of ['7', NaN, null])
      expect(restoreTaskSuggestions([{ ...queued, queuedAt }])).toEqual([
        suggestion({ requestId: 'plan-1' }),
      ]);
    expect(restoreTaskSuggestions([suggestion({ queuedAt: 7 })])).toEqual([suggestion()]);
    expect(
      restoreTaskSuggestions([{ ...queued, status: 'dismissed', answeredAt: 8 }])?.[0],
    ).not.toHaveProperty('queuedAt');
  });

  it('keeps “start when done” through saving, only for a card that still waits for its task', () => {
    const armed = suggestion({ startWhenDone: true });
    expect(restoreTaskSuggestions([armed])).toEqual([armed]);
    expect(restoreTaskSuggestions([{ ...armed, startWhenDone: 'yes' }])).toEqual([suggestion()]);
    expect(
      restoreTaskSuggestions([{ ...armed, status: 'dismissed', answeredAt: 8 }])?.[0],
    ).not.toHaveProperty('startWhenDone');
  });

  it('keeps the model a card starts with through saving, but none its CLI refuses', () => {
    const proposal = suggestion({
      requestId: 'plan-1',
      modelChoice: { provider: 'claude', model: 'haiku', effort: 'low' },
    });
    expect(restoreTaskSuggestions([proposal])).toEqual([proposal]);
    // It becomes CLI arguments; the card stays, with the agent's own model.
    for (const modelChoice of [
      { provider: 'claude', model: '--debug', effort: '' },
      { provider: 'opencode', model: '', effort: '' },
    ])
      expect(restoreTaskSuggestions([{ ...proposal, modelChoice }])).toEqual([
        suggestion({ requestId: 'plan-1' }),
      ]);
  });

  it('checks the app’s answers before the main process passes them on', () => {
    const proposalId = 'suggestion_ab12cd34';
    expect(parseTaskProposalResult({ status: 'awaiting_approval', proposalId })).toEqual({
      status: 'awaiting_approval',
      proposalId,
    });
    const waiting = { status: 'awaiting_approval', proposalId };
    const chosen = { ...waiting, model: 'gpt-5.1-codex', effort: 'high' };
    expect(parseTaskProposalResult(chosen)).toEqual(chosen);
    expect(parseTaskProposalResult({ ...waiting, model: 'two words', effort: 7 })).toEqual(waiting);
    const queued = { status: 'queued', proposalId, model: 'haiku' };
    expect(parseTaskProposalResult(queued)).toEqual(queued);
    const replaced = { ...queued, replacedPrompt: 'Fix the\nlogin flow.' };
    expect(parseTaskProposalResult(replaced)).toEqual(replaced);
    expect(parseTaskProposalResult({ ...queued, replacedPrompt: 7 })).toEqual(queued);
    expect(parseTaskProposalResult({ status: 'started', proposalId, taskId: 'task-1' })).toEqual({
      status: 'started',
      proposalId,
      taskId: 'task-1',
    });
    expect(parseTaskProposalResult({ status: 'started', proposalId, taskId: '../x' })).toEqual({
      status: 'started',
      proposalId,
    });
    expect(() => parseTaskProposalResult({ status: 'pending', proposalId })).toThrow();
    expect(() => parseTaskProposalResult({ status: 'dismissed', proposalId: 'x' })).toThrow();
    expect(
      parseWaitingTaskProposals([
        { proposalId, name: 'Fix auth', state: 'awaiting_approval' },
        { proposalId, name: 'Fix docs', state: 'queued', project: 'Other App' },
        { proposalId, name: 'Fix more', state: 'queued', startError: 'No space left' },
        { proposalId, name: 'Odd', state: 7, project: 7, startError: 'x'.repeat(301) },
        { proposalId: 'junk', name: 'Dropped' },
        { proposalId, name: '' },
        null,
      ]),
    ).toEqual([
      { proposalId, name: 'Fix auth', state: 'awaiting_approval' },
      { proposalId, name: 'Fix docs', state: 'queued', project: 'Other App' },
      { proposalId, name: 'Fix more', state: 'queued', startError: 'No space left' },
      { proposalId, name: 'Odd', state: 'awaiting_approval' },
    ]);
    expect(parseWaitingTaskProposals('junk')).toEqual([]);
  });
});
