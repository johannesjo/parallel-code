import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../ipc/channels.js';
import { registerProjectDataHandlers } from './register.js';
import { reattachProjectData } from './storage.js';

const handlers = vi.hoisted(() => new Map<string, (e: unknown, args: unknown) => unknown>());

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, args: unknown) => unknown) =>
      handlers.set(channel, fn),
  },
}));
vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => '/user-data' }));
vi.mock('./storage.js', async (original) => ({
  ...(await original<typeof import('./storage.js')>()),
  reattachProjectData: vi.fn(),
}));

const notifyMemoryChanged = vi.fn();

function reattach(): unknown {
  const handler = handlers.get(IPC.ProjectDataReattach);
  if (!handler) throw new Error('handler not registered');
  return handler({}, { projectId: 'proj', projectPath: '/repo', currentProjectIds: ['proj'] });
}

beforeEach(() => {
  notifyMemoryChanged.mockReset();
  vi.mocked(reattachProjectData).mockReset();
  registerProjectDataHandlers(notifyMemoryChanged);
});

it('tells memory views to reload when kept data comes back, and only then', async () => {
  vi.mocked(reattachProjectData).mockResolvedValue(true);
  await expect(reattach()).resolves.toBe(true);
  expect(notifyMemoryChanged).toHaveBeenCalledWith('proj');

  notifyMemoryChanged.mockClear();
  vi.mocked(reattachProjectData).mockResolvedValue(false);
  await expect(reattach()).resolves.toBe(false);
  expect(notifyMemoryChanged).not.toHaveBeenCalled();
});
