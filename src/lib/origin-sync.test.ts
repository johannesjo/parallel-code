import { describe, expect, it } from 'vitest';
import { originSync } from './origin-sync';
import type { WorktreeStatus } from '../ipc/types';

const base: WorktreeStatus = {
  has_committed_changes: true,
  has_uncommitted_changes: false,
  current_branch: 'task/x',
  base_branch: 'main',
};

describe('originSync', () => {
  it('shows nothing before a read, without an origin, or with nothing to push', () => {
    expect(originSync(undefined)).toBeNull();
    expect(originSync(base)).toBeNull();
    expect(originSync({ ...base, remote: 'unpushed', has_committed_changes: false })).toBeNull();
  });

  it('confirms a pushed branch quietly', () => {
    expect(originSync({ ...base, remote: 'pushed' })).toMatchObject({
      text: '✓ pushed',
      tone: 'ok',
    });
  });

  it('notes uncommitted work that a pushed branch does not include', () => {
    const sync = originSync({ ...base, remote: 'pushed', has_uncommitted_changes: true });
    expect(sync).toMatchObject({ text: '✓ pushed', tone: 'muted' });
    expect(sync?.title).toContain('Uncommitted changes are not on origin');
  });

  it('marks a never-pushed branch as local only, without alarm', () => {
    expect(originSync({ ...base, remote: 'unpushed' })).toMatchObject({
      text: 'local only',
      tone: 'muted',
    });
  });

  it('flags commits origin lacks, commits only origin has, and both', () => {
    const differs = { ...base, remote: 'differs' as const };
    expect(originSync({ ...differs, remote_divergence: { ahead: 2, behind: 0 } })).toMatchObject({
      text: '↑2 unpushed',
      tone: 'attention',
    });
    expect(originSync({ ...differs, remote_divergence: { ahead: 0, behind: 1 } })).toMatchObject({
      text: '↓1 behind origin',
      tone: 'attention',
    });
    expect(originSync({ ...differs, remote_divergence: { ahead: 3, behind: 1 } })).toMatchObject({
      text: '↑3 ↓1 diverged',
      tone: 'attention',
    });
    expect(originSync(differs)).toMatchObject({ text: '≠ origin', tone: 'attention' });
  });
});
