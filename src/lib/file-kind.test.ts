import { expect, it, vi } from 'vitest';
import { fileLinkKind } from './file-kind';

vi.mock('./platform', () => ({ osPlatform: 'win32' }));

it('keeps scripts Windows would run out of the default app there', () => {
  // The main process refuses to open these, so no link offers it.
  expect(fileLinkKind('C:\\w\\notes.js')).toBe('executable');
  expect(fileLinkKind('C:\\w\\tool.py')).toBe('executable');
  expect(fileLinkKind('C:\\w\\main.ts')).toBe('text');
});
