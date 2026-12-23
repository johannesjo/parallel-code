import { describe, expect, it } from 'vitest';
import {
  buildCloudHandoffPrompt,
  cloudLaunchArgs,
  isClaudeCommand,
  remoteControlCommand,
  uncommittedLabel,
} from './claude-cloud';

describe('isClaudeCommand', () => {
  it('matches the claude CLI by name or path', () => {
    expect(isClaudeCommand('claude')).toBe(true);
    expect(isClaudeCommand('/usr/local/bin/claude')).toBe(true);
    expect(isClaudeCommand('C:\\Users\\me\\bin\\claude')).toBe(true);
  });

  it('rejects other agents', () => {
    expect(isClaudeCommand('codex')).toBe(false);
    expect(isClaudeCommand('/opt/claude-wrapper')).toBe(false);
  });
});

describe('remoteControlCommand', () => {
  it('names the session after the task on the first run', () => {
    expect(remoteControlCommand('Fix login bug', true)).toBe('/remote-control Fix login bug');
  });

  it('keeps a multi-line name on one line', () => {
    expect(remoteControlCommand('  Fix\nlogin\t bug ', true)).toBe('/remote-control Fix login bug');
  });

  it('caps a long name', () => {
    expect(remoteControlCommand('a'.repeat(200), true)).toBe(`/remote-control ${'a'.repeat(80)}`);
  });

  it('opens the status panel without a name once connected', () => {
    expect(remoteControlCommand('Fix login bug', false)).toBe('/remote-control');
  });

  it('omits an empty name', () => {
    expect(remoteControlCommand('   ', true)).toBe('/remote-control');
  });
});

describe('cloudLaunchArgs', () => {
  it('passes the trimmed prompt as one argument', () => {
    expect(cloudLaunchArgs('  Finish the "auth" refactor; run $(tests)\n')).toEqual([
      '--cloud=Finish the "auth" refactor; run $(tests)',
    ]);
  });

  it('keeps a prompt that starts with a dash from being read as a flag', () => {
    expect(cloudLaunchArgs('-v is broken')).toEqual(['--cloud=-v is broken']);
  });
});

describe('buildCloudHandoffPrompt', () => {
  it('names only the task when nothing else is known', () => {
    expect(buildCloudHandoffPrompt({ taskName: ' Fix login ' })).toBe(
      'Continue this task: Fix login\n\nThe branch has the work so far.',
    );
  });

  it('carries the goal, recent instructions and branch state', () => {
    const prompt = buildCloudHandoffPrompt({
      taskName: 'Fix login',
      goal: 'Make login work with SSO',
      recentPrompts: ['Make login work with SSO', 'also add a test', 'run the linter'],
      baseBranch: 'main',
      commitSubjects: ['feat: sso'],
      files: [{ path: 'src/login.ts', added: 10, removed: 2 }],
      uncommitted: true,
    });
    expect(prompt).toContain('## Goal\nMake login work with SSO');
    expect(prompt).toContain('- also add a test\n- run the linter');
    expect(prompt).not.toMatch(/- Make login work with SSO/);
    expect(prompt).toContain('(base: main)');
    expect(prompt).toContain('- src/login.ts (+10 -2)');
    expect(prompt).toContain('not committed');
  });

  it('caps listed files and total length', () => {
    const files = Array.from({ length: 30 }, (_, i) => ({
      path: `f${i}.ts`,
      added: 1,
      removed: 0,
    }));
    const prompt = buildCloudHandoffPrompt({ taskName: 't', files });
    expect(prompt).toContain('… and 10 more');
    expect(buildCloudHandoffPrompt({ taskName: 't', goal: 'x'.repeat(20000) }).length).toBeLessThan(
      6100,
    );
  });
});

describe('uncommittedLabel', () => {
  it('names the files and says when there are more', () => {
    expect(uncommittedLabel({ count: 1, paths: ['a.ts'] })).toBe(
      '1 uncommitted changed file (a.ts)',
    );
    expect(uncommittedLabel({ count: 7, paths: ['a.ts', 'b.ts'] })).toBe(
      '7 uncommitted changed files (a.ts, b.ts, …)',
    );
    expect(uncommittedLabel({ count: 3, untracked: 1, paths: ['a', 'b', 'c'] })).toBe(
      '3 uncommitted changed files (a, b, c), 1 of them new',
    );
    expect(uncommittedLabel({ count: 1, untracked: 1, paths: ['.env.local'] })).toBe(
      '1 uncommitted changed file (.env.local), a new file',
    );
  });
});
