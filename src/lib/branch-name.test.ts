import { describe, expect, it } from 'vitest';
import { findBranchPrefixConflict } from './branch-name';

describe('findBranchPrefixConflict', () => {
  it('finds an existing branch that a leading path of the new branch would replace', () => {
    expect(findBranchPrefixConflict('task/fix-login-…', ['main', 'task'])).toBe('task');
    expect(findBranchPrefixConflict('session/jdoe/2026-12-03-fix', ['session'])).toBe('session');
    expect(findBranchPrefixConflict('session/jdoe/2026-12-03-fix', ['session/jdoe'])).toBe(
      'session/jdoe',
    );
  });

  it('ignores branches that only share leading characters', () => {
    expect(findBranchPrefixConflict('session/jdoe/x', ['sess', 'session/jd', 'main'])).toBeNull();
  });
});
