import { expect, it } from 'vitest';
import type { ChangedFile } from '../ipc/types';
import { buildFileTree, flattenVisibleTree } from './file-tree';

const file = (path: string): ChangedFile => ({
  path,
  status: '?',
  lines_added: 0,
  lines_removed: 0,
  committed: false,
});

it('names a repository inside the worktree, which git lists with a slash at the end', () => {
  const rows = flattenVisibleTree(
    buildFileTree(['src/lib/a.ts', 'tools/widget/', 'vendor/'].map(file)),
    new Set(),
  );
  expect(rows.map(({ node, depth, isDir }) => [depth, node.name, node.path, isDir])).toEqual([
    [0, 'src/lib', 'src/lib', true],
    [1, 'a.ts', 'src/lib/a.ts', false],
    [0, 'tools', 'tools', true],
    [1, 'widget/', 'tools/widget/', false],
    [0, 'vendor/', 'vendor/', false],
  ]);
});
