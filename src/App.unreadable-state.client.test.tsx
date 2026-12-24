import assert from 'node:assert/strict';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC } from '../electron/ipc/channels';
import App from './App';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('./lib/ipc', () => ({
  invoke,
  fireAndForget: vi.fn(),
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./components/TilingLayout', () => ({ TilingLayout: () => <div>[terminals]</div> }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The page also starts again after its renderer died, when a read can fail for a passing
// reason such as too many open files. An empty app would then save itself over everything.
it.each<[string, () => Promise<unknown>, string]>([
  ['cannot be read', () => Promise.reject(new Error('EMFILE: too many open files')), 'EMFILE'],
  ['is no state', () => Promise.resolve('[]'), 'not saved in a form this version knows'],
])('says so when the saved state %s, saves nothing, and reloads', async (_what, load, reason) => {
  vi.stubGlobal('electron', {
    ipcRenderer: { invoke: vi.fn(() => Promise.resolve()), on: () => () => undefined },
    setZoomFactor: () => undefined,
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => undefined);
  invoke.mockImplementation((channel: string) =>
    channel === IPC.LoadAppState ? load() : Promise.resolve([]),
  );
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <App />, container);
  await vi.waitFor(() =>
    expect(container.textContent).toContain('Your projects and tasks could not be opened'),
  );
  expect(container.textContent).toContain(reason);
  expect(container.textContent).not.toContain('[terminals]');

  window.dispatchEvent(new Event('beforeunload'));
  expect(invoke.mock.calls.some(([channel]) => channel === IPC.SaveAppState)).toBe(false);

  const button = container.querySelector('button');
  assert(button);
  expect(button.textContent).toBe('Reload');
  button.click();
  expect(reload).toHaveBeenCalledTimes(1);
});
