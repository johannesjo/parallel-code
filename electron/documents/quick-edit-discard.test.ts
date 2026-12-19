import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { openQuickEdit, stopAllQuickEditSyncs } from './quick-edit.js';
import { ensureClaudeSandboxFiles } from '../ipc/git-worktree.js';
import { ensurePlansDirectory } from '../ipc/plans.js';
import { discardUnusedQuickEdit } from './quick-edit-discard.js';

const made: string[] = [];

function tmpFolder(): string {
  // Native, so Windows short names (RUNNER~1) come out spelled in full, as git spells them.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-quickdiscard-')));
  made.push(dir);
  return dir;
}

/** A spec inside a code repository, the usual home of a quick edit. */
function spec(): string {
  const repo = tmpFolder();
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const file = path.join(repo, 'spec.md');
  fs.writeFileSync(file, '# Spec\n');
  return file;
}

afterEach(() => {
  stopAllQuickEditSyncs();
  while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

describe('discardUnusedQuickEdit', () => {
  it('deletes a copy that holds nothing beyond the original', async () => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(true);
    expect(fs.existsSync(projectRoot)).toBe(false);
    expect(fs.existsSync(`${projectRoot}.synced`)).toBe(false);
    expect(fs.existsSync(`${projectRoot}.discarding`)).toBe(false);
  });

  it('writes the last edit to the original before deleting the copy', async () => {
    const data = tmpFolder();
    const original = spec();
    const { projectRoot } = await openQuickEdit(data, original);
    fs.writeFileSync(path.join(projectRoot, 'spec.md'), '# Spec\n\nTyped just now.\n');

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(true);
    expect(fs.readFileSync(original, 'utf8')).toBe('# Spec\n\nTyped just now.\n');
  });

  it.each([
    ['a file in a folder of its own', 'notes/x.md'],
    ['a second document', 'other.md'],
  ])('keeps a copy holding %s, such as an agent writes', async (_label, rel) => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    fs.mkdirSync(path.dirname(path.join(projectRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, rel), 'agent notes\n');

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, rel))).toBe(true);
  });

  it.each([
    ['a comment', '.parallel/annotations.json', '{"version":1,"annotations":[{"id":"a"}]}'],
    ['a proposal run', '.parallel/runs/r1.json', '{}'],
    ['tour notes', '.parallel/tour-notes.json', '{}'],
  ])('keeps a copy holding %s', async (_label, rel, content) => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    fs.mkdirSync(path.dirname(path.join(projectRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, rel), content);

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, rel))).toBe(true);
  });

  it('deletes a copy whose agent started but was never asked anything', async () => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    // What every agent start runs in its folder (electron/ipc/pty.ts, register.ts).
    await ensureClaudeSandboxFiles(projectRoot);
    ensurePlansDirectory(projectRoot);

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(true);
    expect(fs.existsSync(projectRoot)).toBe(false);
  });

  it.each([
    ['a plan', '.claude/plans/plan.md', '# Plan\n'],
    ['its own settings', '.claude/settings.local.json', '{"model":"opus"}\n'],
    [
      'settings beside the plans folder',
      '.claude/settings.local.json',
      '{"plansDirectory":"./.claude/plans","permissions":{"allow":["Bash"]}}\n',
    ],
    ['another file', '.claude/commands/x.md', 'Do x\n'],
  ])('keeps a copy whose agent folder holds %s', async (_label, rel, content) => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    await ensureClaudeSandboxFiles(projectRoot);
    ensurePlansDirectory(projectRoot);
    fs.mkdirSync(path.dirname(path.join(projectRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(projectRoot, rel), content);

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(false);
    expect(fs.existsSync(path.join(projectRoot, rel))).toBe(true);
  });

  it('deletes a copy whose comments file lists none', async () => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    fs.mkdirSync(path.join(projectRoot, '.parallel'));
    fs.writeFileSync(
      path.join(projectRoot, '.parallel', 'annotations.json'),
      '{"version":1,"annotations":[]}',
    );

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(true);
  });

  it('keeps a copy whose edit could not reach the deleted original', async () => {
    const data = tmpFolder();
    const original = spec();
    const { projectRoot } = await openQuickEdit(data, original);
    fs.writeFileSync(path.join(projectRoot, 'spec.md'), '# Spec\n\nOnly here.\n');
    fs.rmSync(original);

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(false);
    expect(fs.readFileSync(path.join(projectRoot, 'spec.md'), 'utf8')).toContain('Only here.');
  });

  it('keeps a copy edited after its sync stopped, as after a crash', async () => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    stopAllQuickEditSyncs();
    fs.writeFileSync(path.join(projectRoot, 'spec.md'), '# Spec\n\nNever synced.\n');

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(false);
  });

  it('finishes a delete that failed after renaming the copy', async () => {
    const data = tmpFolder();
    const { projectRoot } = await openQuickEdit(data, spec());
    stopAllQuickEditSyncs();
    fs.renameSync(projectRoot, `${projectRoot}.discarding`);

    expect(discardUnusedQuickEdit(data, projectRoot)).toBe(true);
    expect(fs.existsSync(`${projectRoot}.discarding`)).toBe(false);
    expect(fs.existsSync(`${projectRoot}.synced`)).toBe(false);
  });

  it('refuses a folder outside the quick-edit copies', () => {
    const data = tmpFolder();
    const elsewhere = tmpFolder();
    expect(() => discardUnusedQuickEdit(data, elsewhere)).toThrow('not a quick edit');
    expect(fs.existsSync(elsewhere)).toBe(true);
  });
});
