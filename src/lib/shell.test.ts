import { expect, it, vi } from 'vitest';
import { openInEditor } from './shell';

it('fails with the reason alone, which the notice shows as it is', async () => {
  const call = vi.fn(async () => {
    throw new Error(
      'Error invoking remote method \'__shell_open_in_editor\': Error: Failed to launch "zed"',
    );
  });
  vi.stubGlobal('window', { electron: { ipcRenderer: { invoke: call } } });
  await expect(openInEditor('zed', '/repo')).rejects.toThrow(/^Failed to launch "zed"$/);
});
