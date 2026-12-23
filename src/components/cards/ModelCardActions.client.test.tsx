import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardDefinition } from '../../lib/cards';

const { mockRequest, mockInvoke } = vi.hoisted(() => ({
  mockRequest: vi.fn(),
  mockInvoke: vi.fn(),
}));
vi.mock('../../lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/ipc')>()),
  Channel: class {
    dispose = vi.fn();
  },
  invoke: mockInvoke,
}));
vi.mock('../../store/check-suite-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/check-suite-state')>()),
  getTaskChecks: () => [{ id: 'lint', name: 'Lint', kind: 'static', command: 'npm run lint' }],
}));
vi.mock('../../lib/model-request', () => ({ startModelRequest: mockRequest }));
vi.mock('../../lib/load-task-diff', () => ({
  loadTaskDiff: () => Promise.resolve({ rawDiff: 'diff --git a/x b/x\n+y', cwd: '/wt' }),
  getTaskDiffBaseBranch: (_mode: string, base?: string) => base,
}));

import { setStore, store } from '../../store/core';
import { CardView } from './CardView';

function card(trigger: 'manual' | 'after-turn', checkId?: string): CardDefinition {
  return {
    id: 'next',
    name: 'Next step',
    description: '',
    source: {
      kind: 'model',
      model: 'default',
      prompt: 'Say.',
      inputs: ['diff'],
      trigger,
      ...(checkId && { checkId }),
    },
    slots: [{ id: 'now', type: 'line', label: 'Next' }],
    enabled: true,
  };
}

let dispose: (() => void) | undefined;
beforeEach(() => {
  mockRequest.mockReset();
  mockInvoke.mockReset();
  setStore('showCards', true);
  setStore('tasks', {
    t1: { id: 't1', projectId: 'p1', worktreePath: '/wt', gitIsolation: 'none', agentIds: [] },
  } as never);
});
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

function show(definition: CardDefinition): void {
  setStore('cardDefinitions', [definition]);
  dispose = render(
    () => <CardView card={definition} task={store.tasks.t1} now={0} />,
    document.body,
  );
}

const button = (name: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent === name);

describe('model card actions', () => {
  it('refreshes a manual card, showing "updating" while it runs', async () => {
    let answer: (text: string) => void = () => {};
    mockRequest.mockImplementation(() => ({
      result: new Promise<string>((resolve) => (answer = resolve)),
      cancel: vi.fn(),
    }));
    show(card('manual'));
    button('Refresh')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('updating'));
    answer('{"now":"Write the migration"}');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Write the migration'));
    expect(document.body.textContent).not.toContain('updating');
  });

  it('says queued without a spinner while its check waits, then updating', async () => {
    let finishCheck: (result: unknown) => void = () => {};
    mockInvoke.mockReturnValueOnce(new Promise((resolve) => (finishCheck = resolve)));
    mockRequest.mockReturnValue({
      result: Promise.resolve('{"now":"Fix the lint error"}'),
      cancel: vi.fn(),
    });
    show(card('manual', 'lint'));
    const spinner = () => document.querySelector('.card-spinner');
    button('Refresh')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('queued'));
    expect(document.body.textContent).not.toContain('updating');
    expect(spinner()).toBeNull();
    mockInvoke.mock.calls[0][1].onStart.onmessage('2026-12-22T10:00:00Z');
    expect(document.body.textContent).toContain('updating');
    expect(document.body.textContent).not.toContain('queued');
    expect(spinner()).not.toBeNull();
    finishCheck({ run: { status: 'failed', exitCode: 1, outputTail: 'x' } });
    await vi.waitFor(() => expect(document.body.textContent).toContain('Fix the lint error'));
    expect(document.body.textContent).not.toContain('updating');
  });

  it('shows the error, not queued, when its check fails before it starts', async () => {
    let failCheck: (error: Error) => void = () => {};
    mockInvoke.mockReturnValueOnce(new Promise((_, reject) => (failCheck = reject)));
    // Its own card: run state outlives a test, and the Retry test needs one that never failed.
    show({ ...card('manual', 'lint'), id: 'failing' });
    button('Refresh')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('queued'));
    failCheck(new Error('No such folder'));
    await vi.waitFor(() =>
      expect(document.querySelector('.card-error-detail')?.textContent).toBe('No such folder'),
    );
    expect(document.body.textContent).not.toContain('queued');
    expect(button('Retry')?.disabled).toBe(false);
  });

  it('shows the error and a Retry that runs it again', async () => {
    mockRequest.mockImplementation(() => ({
      result: Promise.reject(new Error('Rate limited')),
      cancel: vi.fn(),
    }));
    show(card('after-turn'));
    expect(button('Refresh')).toBeUndefined();
    button('Retry')?.click();
    expect(mockRequest).not.toHaveBeenCalled();
    const { runModelCard } = await import('../../store/card-models');
    await runModelCard('t1', 'next', { force: true });
    await vi.waitFor(() =>
      expect(document.querySelector('.card-error-detail')?.textContent).toBe('Rate limited'),
    );
    button('Retry')?.click();
    await vi.waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
  });
});
