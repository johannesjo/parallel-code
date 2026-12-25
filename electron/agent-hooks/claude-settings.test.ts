import { describe, expect, it } from 'vitest';
import { buildClaudeHookSettings, buildStatusLineSetting } from './claude-settings.js';

describe('buildClaudeHookSettings', () => {
  const settings = buildClaudeHookSettings('/Users/me/Library/App Support/hook.sh', '/guard.sh');

  it('registers turn, sub-agent, tool, and notification events', () => {
    expect(Object.keys(settings.hooks).sort()).toEqual(
      [
        'Notification',
        'PermissionRequest',
        'PostToolUse',
        'PostToolUseFailure',
        'PreToolUse',
        'SessionStart',
        'Stop',
        'StopFailure',
        'SubagentStart',
        'SubagentStop',
        'UserPromptSubmit',
      ].sort(),
    );
  });

  it('matches every tool and only the blocking notification types', () => {
    expect(settings.hooks.PreToolUse[0].matcher).toBe('*');
    expect(settings.hooks.PermissionRequest[0].matcher).toBe('*');
    expect(settings.hooks.Stop[0].matcher).toBeUndefined();
    expect(settings.hooks.Notification[0].matcher).toBe(
      'permission_prompt|idle_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog',
    );
  });

  it("adds Project chat's guard after the status hook, for file-writing and sub-agent tools", () => {
    expect(settings.hooks.PreToolUse[1]).toEqual({
      matcher: 'Edit|Write|MultiEdit|NotebookEdit|Agent|Task',
      hooks: [{ type: 'command', command: "/bin/sh '/guard.sh'", timeout: 10 }],
    });
  });

  it('runs the script through /bin/sh with the path quoted and a short timeout', () => {
    const hook = settings.hooks.Stop[0].hooks[0];
    expect(hook).toEqual({
      type: 'command',
      command: "/bin/sh '/Users/me/Library/App Support/hook.sh'",
      timeout: 10,
    });
  });

  it('does not register compaction hooks, which fire mid-turn', () => {
    expect(settings.hooks.PreCompact).toBeUndefined();
    expect(settings.hooks.PostCompact).toBeUndefined();
  });
});

describe('buildStatusLineSetting', () => {
  const script = '/Users/me/App Support/statusline.sh';

  it('runs the script alone when the user has no status line', () => {
    expect(buildStatusLineSetting(script, null)).toEqual({
      type: 'command',
      command: "/bin/sh '/Users/me/App Support/statusline.sh'",
    });
  });

  it("passes the user's command as one quoted argument and keeps their display options", () => {
    expect(
      buildStatusLineSetting(script, {
        type: 'command',
        command: "~/.claude/line.sh 'x'",
        padding: 1,
        refreshInterval: 5,
        hideVimModeIndicator: true,
      }),
    ).toEqual({
      type: 'command',
      command: `/bin/sh '/Users/me/App Support/statusline.sh' '~/.claude/line.sh '\\''x'\\'''`,
      padding: 1,
      refreshInterval: 5,
      hideVimModeIndicator: true,
    });
  });

  it('adds the status line next to the hooks only when given one', () => {
    expect(buildClaudeHookSettings('/hook.sh', '/guard.sh').statusLine).toBeUndefined();
    const statusLine = buildStatusLineSetting(script, null);
    expect(buildClaudeHookSettings('/hook.sh', '/guard.sh', statusLine).statusLine).toBe(
      statusLine,
    );
  });
});
