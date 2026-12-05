import { describe, expect, it, vi } from 'vitest';
import { createActionGate, createRateLimit, needsPermission, pageDigest } from './action-gate';
import type { VizAction } from './types';

const stop: VizAction = { action: 'stopAgent', taskId: 't1' };
const open: VizAction = { action: 'openTask', taskId: 't1' };

function gate(overrides: Partial<Parameters<typeof createActionGate>[0]> = {}) {
  const options = {
    trusted: false,
    isAllowed: vi.fn(async () => false),
    ask: vi.fn(async () => true),
    perform: vi.fn(async () => 'done'),
    take: vi.fn(() => true),
    ...overrides,
  };
  return { run: createActionGate(options), ...options };
}

describe('page digest', () => {
  it('is the SHA-256 of the page text', async () => {
    // The standard test vector for "abc" (FIPS 180-2).
    expect(await pageDigest('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('which actions need permission', () => {
  it('lets a page send the user somewhere, and asks before it acts on agents', () => {
    expect(needsPermission(open)).toBe(false);
    expect(needsPermission({ action: 'finishTask', taskId: 't1' })).toBe(false);
    // The user answers in the app's own panel; the page never sees or sends the answer.
    expect(needsPermission({ action: 'answerTask', taskId: 't1' })).toBe(false);
    expect(needsPermission({ action: 'openNewTask', projectId: 'p1', prompt: 'hi' })).toBe(false);
    expect(needsPermission(stop)).toBe(true);
    expect(needsPermission({ action: 'sendMessage', taskId: 't1', text: 'hi' })).toBe(true);
    expect(needsPermission({ action: 'newTask', projectId: 'p1', prompt: 'hi' })).toBe(true);
  });
});

describe('action gate', () => {
  it('opens a task without asking', async () => {
    const g = gate();
    await expect(g.run(open)).resolves.toBe('done');
    expect(g.ask).not.toHaveBeenCalled();
  });

  it('asks before the first action on an agent and refuses when the user says no', async () => {
    const g = gate({ ask: vi.fn(async () => false) });
    await expect(g.run(stop)).rejects.toThrow('Not allowed');
    expect(g.perform).not.toHaveBeenCalled();
  });

  it('takes a no as the answer for as long as the page stays open', async () => {
    const g = gate({ ask: vi.fn(async () => false) });
    await expect(g.run(stop)).rejects.toThrow('Not allowed');
    await expect(g.run(stop)).rejects.toThrow('Not allowed');
    expect(g.ask).toHaveBeenCalledTimes(1);
  });

  it('acts once the user allows it, and does not ask a page that is already allowed', async () => {
    const asked = gate();
    await expect(asked.run(stop)).resolves.toBe('done');
    expect(asked.ask).toHaveBeenCalledTimes(1);

    const allowed = gate({ isAllowed: vi.fn(async () => true) });
    await allowed.run(stop);
    expect(allowed.ask).not.toHaveBeenCalled();
    expect(allowed.perform).toHaveBeenCalledWith(stop);
  });

  it('never asks a page that ships with the app', async () => {
    const g = gate({ trusted: true });
    await g.run(stop);
    expect(g.isAllowed).not.toHaveBeenCalled();
    expect(g.ask).not.toHaveBeenCalled();
  });

  it('shows one question for actions that arrive while it is open', async () => {
    let answer: (allowed: boolean) => void = () => {};
    const g = gate({ ask: vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve))) });
    const both = Promise.all([g.run(stop), g.run(stop)]);
    await vi.waitFor(() => expect(g.ask).toHaveBeenCalled());
    answer(true);
    await both;
    expect(g.ask).toHaveBeenCalledTimes(1);
    expect(g.perform).toHaveBeenCalledTimes(2);
  });

  it('refuses once the page has used up its budget', async () => {
    const g = gate({ isAllowed: vi.fn(async () => true), take: vi.fn(() => false) });
    await expect(g.run(stop)).rejects.toThrow('Too many actions');
    expect(g.take).toHaveBeenCalledWith(stop);
    expect(g.perform).not.toHaveBeenCalled();
  });
});

describe('rate limit', () => {
  it('allows the budget, then nothing until the window has passed', () => {
    let time = 0;
    const take = createRateLimit(2, 1000, () => time);
    expect([take(), take(), take()]).toEqual([true, true, false]);
    time = 999;
    expect(take()).toBe(false);
    time = 1000;
    expect(take()).toBe(true);
  });
});
