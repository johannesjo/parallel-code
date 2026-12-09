import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { SubTaskStrip } from './SubTaskStrip';
import { setStore } from '../store/core';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../lib/ipc', () => ({ invoke }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore('verboseLogging', false);
});

it('says the MCP logs could not be read instead of loading for good', async () => {
  invoke.mockRejectedValueOnce(new Error('coordinator gone'));
  setStore('verboseLogging', true);
  dispose = render(() => <SubTaskStrip coordinatorTaskId="coordinator" />, document.body);

  document.querySelector<HTMLButtonElement>('.subtask-strip-logs')?.click();

  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('coordinator gone'),
  );
  expect(document.body.textContent).not.toContain('Loading…');
});
