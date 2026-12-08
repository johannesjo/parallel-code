import { afterEach, expect, it, vi } from 'vitest';
import { dataTransferToShellArgs } from './terminalDrop';

vi.mock('./platform', () => ({ osPlatform: 'win32' }));

const g = globalThis as { window?: unknown };
const originalWindow = g.window;
afterEach(() => {
  g.window = originalWindow;
});

it('quotes dropped Windows paths that need it', async () => {
  const paths = ['C:\\Users\\me\\a.png', 'C:\\Users\\me\\My Shots\\b.png'];
  g.window = { electron: { getPathForFile: vi.fn(() => paths.shift() ?? '') } };
  const files = [{ name: 'a.png' }, { name: 'b.png' }] as unknown as FileList;

  await expect(dataTransferToShellArgs({ files } as unknown as DataTransfer)).resolves.toBe(
    'C:\\Users\\me\\a.png "C:\\Users\\me\\My Shots\\b.png"',
  );
});
