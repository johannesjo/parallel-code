import { afterEach, expect, it, vi } from 'vitest';
import type { BlockEditTarget } from './BlockEditor';

const SOURCE = '# Plan\n\nShip in May.\n';
const target: BlockEditTarget = {
  projectRoot: '/notes',
  documentPath: 'plan.md',
  source: SOURCE,
  block: {
    index: 1,
    type: 'paragraph',
    startLine: 3,
    endLine: 3,
    startOffset: 8,
    endOffset: 20,
    raw: 'Ship in May.',
    html: '<p>Ship in May.</p>',
  },
};

/** The module as a restarted app loads it: nothing in memory, storage kept. */
async function restarted() {
  vi.resetModules();
  return import('./block-edit-state');
}

afterEach(async () => (await restarted()).clearBlockEdits());

it('brings a block draft back after a restart, with the text it was started from', async () => {
  const before = await restarted();
  before.startBlockEdit(target);
  before.setBlockEditDraft(target, 'Ship in July.');

  const after = await restarted();
  expect(after.blockEditIn('/notes', 'plan.md')).toBeNull();
  after.restoreBlockEdit('/notes', 'plan.md');
  const restored = after.blockEditIn('/notes', 'plan.md');
  expect(restored?.draft).toBe('Ship in July.');
  // The original lets a save after an outside change be refused, not overwrite it.
  expect(restored?.target.source).toBe(SOURCE);
  expect(restored?.target.block).toEqual(target.block);
});

async function restoredDraft(): Promise<string | undefined> {
  const after = await restarted();
  after.restoreBlockEdit('/notes', 'plan.md');
  return after.blockEditIn('/notes', 'plan.md')?.draft;
}

it('keeps nothing once the edit is saved or cancelled', async () => {
  const state = await restarted();
  state.startBlockEdit(target);
  state.setBlockEditDraft(target, 'Ship in July.');
  state.endBlockEdit(target);
  expect(await restoredDraft()).toBeUndefined();
});

it('keeps nothing once the draft is typed back to the original', async () => {
  const state = await restarted();
  state.startBlockEdit(target);
  state.setBlockEditDraft(target, 'Ship in July.');
  state.setBlockEditDraft(target, undefined);
  expect(await restoredDraft()).toBeUndefined();
});

it('drops the drafts of a removed project', async () => {
  const state = await restarted();
  state.startBlockEdit(target);
  state.setBlockEditDraft(target, 'Ship in July.');
  state.forgetBlockEdits('/notes');
  expect(await restoredDraft()).toBeUndefined();
});
