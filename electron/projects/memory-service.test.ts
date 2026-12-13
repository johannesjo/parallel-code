import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MemoryEntry } from '../shared/memory.js';

const mocks = vi.hoisted(() => ({
  readMemory: vi.fn(),
  memoryStaleness: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('./memory.js', () => ({ readMemory: mocks.readMemory }));
vi.mock('./memory-staleness.js', () => ({ memoryStaleness: mocks.memoryStaleness }));
vi.mock('../log.js', () => ({ warn: mocks.warn }));
vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => '/user-data' }));

const { memoryForFirstPrompt } = await import('./memory-service.js');

function entry(id: string, status: MemoryEntry['status'], text: string): MemoryEntry {
  return {
    id,
    text,
    summary: text,
    kind: 'constraint',
    status,
    source: { kind: 'user' },
    createdAt: new Date(0).toISOString(),
  };
}

const context = { projectId: 'proj-1', projectPath: '/repo', baseBranch: 'main' };

beforeEach(() => {
  mocks.memoryStaleness.mockResolvedValue({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('gives the block of active, served entries for a sub-task prompt', async () => {
  mocks.readMemory.mockResolvedValue([
    entry('mem_a', 'active', 'Keep the public API stable.'),
    entry('mem_b', 'proposed', 'Not accepted yet.'),
    entry('mem_c', 'active', 'Removed code.'),
  ]);
  mocks.memoryStaleness.mockResolvedValue({ mem_c: { state: 'removed' } });

  const block = await memoryForFirstPrompt(context);

  expect(mocks.readMemory).toHaveBeenCalledWith('/user-data', 'proj-1');
  expect(block).toContain('Keep the public API stable.');
  expect(block).not.toContain('Not accepted yet.');
  expect(block).not.toContain('Removed code.');
});

it('gives nothing, without failing, when the read fails or never answers', async () => {
  mocks.readMemory.mockRejectedValueOnce(new Error('EACCES'));
  await expect(memoryForFirstPrompt(context)).resolves.toBe('');
  await expect(
    memoryForFirstPrompt(context, 5000, () => {
      throw new Error('no user data');
    }),
  ).resolves.toBe('');

  vi.useFakeTimers();
  mocks.readMemory.mockReturnValueOnce(new Promise(() => {}));
  const late = memoryForFirstPrompt(context, 5000);
  await vi.advanceTimersByTimeAsync(5000);
  await expect(late).resolves.toBe('');
  expect(mocks.warn).toHaveBeenCalledTimes(3);
});
