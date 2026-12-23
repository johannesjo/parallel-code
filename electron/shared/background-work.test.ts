import { describe, expect, it } from 'vitest';
import { createBackgroundWorkClock, isAgentBackgroundWork } from './background-work.js';

describe('createBackgroundWorkClock', () => {
  it('stamps work when first seen and keeps that time while it runs', () => {
    let at = 1_000;
    const clock = createBackgroundWorkClock(() => at);
    expect(clock('agent', 'launch', [{ id: 'a1', kind: 'subagent' }])).toEqual([
      { id: 'a1', kind: 'subagent', since: 1_000 },
    ]);
    at = 5_000;
    // Same work again: nothing to report.
    expect(clock('agent', 'launch', [{ id: 'a1', kind: 'subagent' }])).toBeUndefined();
    expect(
      clock('agent', 'launch', [
        { id: 'a1', kind: 'subagent' },
        { id: 'b2', kind: 'process' },
      ]),
    ).toEqual([
      { id: 'a1', kind: 'subagent', since: 1_000 },
      { id: 'b2', kind: 'process', since: 5_000 },
    ]);
  });

  it('reports the end of the last work once, and nothing for an agent that never had any', () => {
    const clock = createBackgroundWorkClock(() => 1);
    expect(clock('agent', 'launch', [])).toBeUndefined();
    clock('agent', 'launch', [{ id: 'a1', kind: 'subagent' }]);
    expect(clock('agent', 'launch', [])).toEqual([]);
    expect(clock('agent', 'launch', [])).toBeUndefined();
  });

  it('starts a relaunched agent afresh, clearing what its last launch left', () => {
    let at = 1;
    const clock = createBackgroundWorkClock(() => at);
    clock('agent', 'old', [{ id: 'a1', kind: 'subagent' }]);
    at = 2;
    expect(clock('agent', 'new', [])).toEqual([]);
    expect(clock('agent', 'new', [{ id: 'a1', kind: 'subagent' }])).toEqual([
      { id: 'a1', kind: 'subagent', since: 2 },
    ]);
  });
});

describe('isAgentBackgroundWork', () => {
  it('accepts a well-formed message and rejects odd ones', () => {
    const work = [{ id: 'a1', kind: 'process', since: 3 }];
    expect(isAgentBackgroundWork({ agentId: 'x', work })).toBe(true);
    expect(isAgentBackgroundWork({ agentId: 'x', work: [] })).toBe(true);
    expect(
      isAgentBackgroundWork({ agentId: 'x', work: [{ id: 'a1', kind: 'shell', since: 3 }] }),
    ).toBe(false);
    expect(isAgentBackgroundWork({ agentId: 'x', work: [{ id: 'a1', kind: 'process' }] })).toBe(
      false,
    );
    expect(isAgentBackgroundWork({ work })).toBe(false);
    expect(isAgentBackgroundWork(null)).toBe(false);
  });
});
