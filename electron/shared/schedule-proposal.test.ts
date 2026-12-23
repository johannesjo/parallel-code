import { describe, expect, it } from 'vitest';
import { parseScheduleProposal } from './schedule-proposal.js';

const proposal = {
  name: 'Morning check',
  when: { kind: 'weekdays', time: '08:30' },
  prompt: 'Look at new issues.\n\nReport what needs me.',
};

describe('parseScheduleProposal', () => {
  it('starts a task per run unless the agent asks for Project chat', () => {
    expect(parseScheduleProposal(proposal)).toEqual({ ...proposal, target: 'task' });
    expect(parseScheduleProposal({ ...proposal, target: 'project-chat' })).toEqual({
      ...proposal,
      target: 'project-chat',
    });
  });

  it('names a field it does not take, so skipped permissions are never silently dropped', () => {
    expect(() =>
      parseScheduleProposal({ ...proposal, skipPermissions: true, check: 'ls' }),
    ).toThrow('Unknown fields: skipPermissions, check.');
  });

  it.each([
    ['no name', { ...proposal, name: ' ' }, 'name must not be empty.'],
    ['a long name', { ...proposal, name: 'x'.repeat(101) }, 'name must be at most 100 characters.'],
    ['hidden text', { ...proposal, prompt: 'Look\u202e at it.' }, 'hidden characters'],
    [
      'a long prompt',
      { ...proposal, prompt: 'x'.repeat(20_001) },
      'prompt must be at most 20000 characters.',
    ],
    ['no time', { ...proposal, when: undefined }, '"kind":"daily"'],
    ['another target', { ...proposal, target: 'phone' }, 'target must be'],
    ['a list', [proposal], 'schedule_propose takes an object'],
  ])('refuses %s', (_case, value, message) => {
    expect(() => parseScheduleProposal(value)).toThrow(message);
  });
});
