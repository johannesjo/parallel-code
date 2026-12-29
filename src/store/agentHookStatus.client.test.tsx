// The unit suite runs Solid's server build, where nothing re-runs. This one covers
// the readers that share an agent's status and come and go on their own.
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import type { AgentHookStatusState } from '../../electron/agent-hooks/status';
import { applyAgentHookEvent, clearAgentHookStatus, getAgentHookStatus } from './agentHookStatus';

afterEach(() => clearAgentHookStatus('a'));

const report = (state: AgentHookStatusState, event: string) =>
  applyAgentHookEvent({ agentId: 'a', taskId: 't', state, event, at: Date.now() });

function mountReader() {
  const seen = vi.fn();
  const dispose = createRoot((dispose) => {
    createEffect(() => seen(getAgentHookStatus('a')?.state));
    return dispose;
  });
  onTestFinished(dispose);
  return { seen, dispose };
}

it('keeps the other readers of an agent up to date when one goes away', () => {
  const closed = mountReader();
  const open = mountReader();
  report('working', 'UserPromptSubmit');
  expect(closed.seen).toHaveBeenLastCalledWith('working');
  closed.dispose();
  closed.seen.mockClear();
  report('done', 'Stop');
  expect(open.seen).toHaveBeenLastCalledWith('done');
  expect(closed.seen).not.toHaveBeenCalled();
});

it('shows a reader that mounts later what was reported while nobody watched', () => {
  mountReader().dispose();
  report('working', 'UserPromptSubmit');
  const { seen } = mountReader();
  expect(seen).toHaveBeenLastCalledWith('working');
  clearAgentHookStatus('a');
  expect(seen).toHaveBeenLastCalledWith(undefined);
});
