import { beforeEach, expect, it, vi } from 'vitest';
import { Show, createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { invoke } from '../lib/ipc';
import { RemoveProjectConfirm, removeProjectAndHiddenAgents } from './RemoveProjectConfirm';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { removeProject, removeProjectWithTasks } from '../store/store';
import { disposeHiddenAgentTasks } from '../documents/agent-task';

const mockStore = vi.hoisted(() => ({ projects: [{ id: 'p' }] as { id: string }[] }));
vi.mock('../store/store', () => ({
  store: mockStore,
  removeProject: vi.fn(),
  removeProjectWithTasks: vi.fn(),
}));
vi.mock('../store/notification', () => ({
  NOTIFICATION_ERROR_MS: 10_000,
  showNotification: vi.fn(),
}));
vi.mock('./ConfirmDialog', () => ({
  ConfirmDialog: (props: { open: boolean; message: JSX.Element; onConfirm: () => void }) => (
    <div>
      <Show when={props.open}>
        <div class="message">{props.message}</div>
      </Show>
      <button onClick={() => props.onConfirm()}>confirm</button>
    </div>
  ),
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../documents/agent-task', () => ({ disposeHiddenAgentTasks: vi.fn() }));
vi.mock('./project-remove-confirmation', () => ({ getProjectTaskCount: () => 0 }));

beforeEach(() => {
  vi.resetAllMocks();
  mockStore.projects = [{ id: 'p' }];
});

it('disposes hidden agents only after the project is gone', async () => {
  vi.mocked(removeProjectWithTasks).mockImplementation(async () => {
    expect(disposeHiddenAgentTasks).not.toHaveBeenCalled();
    mockStore.projects = [];
  });
  await removeProjectAndHiddenAgents('p', true);
  expect(disposeHiddenAgentTasks).toHaveBeenCalledWith('p');
});

it('keeps hidden agents when the project survives a failed task close', async () => {
  await removeProjectAndHiddenAgents('p', true);
  expect(disposeHiddenAgentTasks).not.toHaveBeenCalled();
});

it('removes a project without tasks directly', async () => {
  vi.mocked(removeProject).mockImplementation(() => {
    mockStore.projects = [];
  });
  await removeProjectAndHiddenAgents('p', false);
  expect(removeProjectWithTasks).not.toHaveBeenCalled();
  expect(disposeHiddenAgentTasks).toHaveBeenCalledWith('p');
});

it('shows a failed removal to the user', async () => {
  vi.mocked(removeProject).mockImplementation(() => {
    throw new Error('disk full');
  });
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(
    () => <RemoveProjectConfirm projectId="p" onDone={() => undefined} />,
    host,
  );
  host.querySelector('button')?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('disk full'), {
    durationMs: NOTIFICATION_ERROR_MS,
  });
  dispose();
  host.remove();
});

it("never shows the previous project's Library count while the next one loads", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockImplementation(async (_channel, args) =>
    (args as { projectId: string }).projectId === 'a' ? { libraryItems: 3 } : new Promise(() => {}),
  );
  const [projectId, setProjectId] = createSignal<string | null>('a');
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(
    () => <RemoveProjectConfirm projectId={projectId()} onDone={() => undefined} />,
    host,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(host.querySelector('.message')?.textContent).toContain('3 finished tasks');
  setProjectId(null);
  setProjectId('b');
  await vi.advanceTimersByTimeAsync(400);
  const message = host.querySelector('.message')?.textContent ?? '';
  expect(message).toContain('Are you sure');
  expect(message).not.toContain('finished task');
  dispose();
  host.remove();
  vi.useRealTimers();
});

it('keeps a dialog that opened before the count arrived as it opened', async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve({ libraryItems: 3 }), 400)),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(
    () => <RemoveProjectConfirm projectId="a" onDone={() => undefined} />,
    host,
  );
  await vi.advanceTimersByTimeAsync(350);
  expect(host.querySelector('.message')).not.toBeNull();
  expect(host.querySelector('.message input')).toBeNull();
  // The late count must not push the buttons down under the cursor.
  await vi.advanceTimersByTimeAsync(150);
  expect(host.querySelector('.message input')).toBeNull();
  dispose();
  host.remove();
  vi.useRealTimers();
});
