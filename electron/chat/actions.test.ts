import { describe, expect, it, vi } from 'vitest';
import { askSideQuestion } from './actions.js';
import type { AgentChat } from './types.js';

const chatWith = (sideQuestion?: AgentChat['sideQuestion']) =>
  ({ sideQuestion }) as unknown as AgentChat;

describe('askSideQuestion', () => {
  it('passes the question and earlier answers to the agent', async () => {
    const ask = vi.fn(async () => 'answer');
    const history = [{ question: 'a', response: 'b' }];
    await expect(askSideQuestion(chatWith(ask), { question: 'why?', history })).resolves.toBe(
      'answer',
    );
    expect(ask).toHaveBeenCalledWith('why?', history);
  });

  it.each([
    ['an empty question', { question: '  ' }],
    ['an overlong question', { question: 'x'.repeat(100_001) }],
    ['history that is not a list', { question: 'q', history: 'nope' }],
    [
      'more than 50 earlier answers',
      { question: 'q', history: Array(51).fill({ question: 'a', response: 'b' }) },
    ],
    ['an earlier answer without text', { question: 'q', history: [{ question: 'a' }] }],
  ])('rejects %s', (_case, args) => {
    expect(() => askSideQuestion(chatWith(vi.fn()), args)).toThrow();
  });

  it('refuses agents that cannot answer side questions', () => {
    expect(() => askSideQuestion(chatWith(), { question: 'q' })).toThrow('cannot answer');
  });
});
