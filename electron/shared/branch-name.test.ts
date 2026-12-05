import { describe, expect, it } from 'vitest';
import { normalizeBranchPattern, renderBranchName } from './branch-name.js';

// Local time, so {date} reads 2026-12-03 in every timezone.
const date = new Date(2026, 11, 3, 23, 30);
const values = { name: 'Fix login redirect', id: 'ab12cd', date };

describe('renderBranchName', () => {
  it('appends the task name and id to a plain prefix', () => {
    expect(renderBranchName('task', values)).toBe('task/fix-login-redirect-ab12cd');
    expect(renderBranchName('team/agents', values)).toBe('team/agents/fix-login-redirect-ab12cd');
  });

  it('fills a full pattern', () => {
    expect(renderBranchName('session/jdoe/{date}-{name}', values)).toBe(
      'session/jdoe/2026-12-03-fix-login-redirect',
    );
    expect(renderBranchName('{name}_{id}', values)).toBe('fix-login-redirect_ab12cd');
  });

  it('keeps dots and underscores of usernames', () => {
    expect(renderBranchName('session/j.doe_x/{date}-{name}', values)).toBe(
      'session/j.doe_x/2026-12-03-fix-login-redirect',
    );
  });

  it('makes literal text safe for git', () => {
    expect(renderBranchName(' Session / John Doe /{date}-{name}', values)).toBe(
      'session/john-doe/2026-12-03-fix-login-redirect',
    );
    expect(renderBranchName('a..b/.hidden/x.lock/{name}', values)).toBe(
      'a.b/hidden/x/fix-login-redirect',
    );
  });

  it('drops separators left dangling by an empty task name', () => {
    expect(renderBranchName('session/jdoe/{date}-{name}', { ...values, name: '!!!' })).toBe(
      'session/jdoe/2026-12-03',
    );
    expect(renderBranchName('{name}', { ...values, name: '' })).toBe('ab12cd');
  });

  it('caps the task name part at 72 characters', () => {
    // 18 × "abc-" is exactly 72; the trailing hyphen is then trimmed.
    const branch = renderBranchName('{name}', { ...values, name: 'abc '.repeat(30) });
    expect(branch).toBe(`${'abc-'.repeat(17)}abc`);
  });
});

describe('normalizeBranchPattern', () => {
  it('keeps placeholders and falls back to task when blank', () => {
    expect(normalizeBranchPattern(' session\\jdoe//{date}-{name}/ ')).toBe(
      'session/jdoe/{date}-{name}',
    );
    expect(normalizeBranchPattern('Agent Work')).toBe('agent-work');
    expect(normalizeBranchPattern('  / ')).toBe('task');
  });

  it('turns unknown placeholders into plain text', () => {
    expect(normalizeBranchPattern('feature/{ticket}-{name}')).toBe('feature/ticket-{name}');
  });
});
