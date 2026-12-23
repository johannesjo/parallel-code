import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../ipc/sandboxed-worktrees.js', () => ({
  sandboxedWorktreeOf: (dir: string) => (dir.startsWith('/docker') ? '/docker' : null),
}));

import {
  buildHeadlessLaunch,
  createHeadlessParser,
  CLAUDE_DOCUMENT_TOOLS,
  dockerFolderLaunch,
} from './agents.js';

describe('buildHeadlessLaunch', () => {
  it('starts a fresh claude session with a fixed id and no shell tools', () => {
    const launch = buildHeadlessLaunch({
      agentId: 'claude-code',
      command: 'claude',
      prompt: 'Do it',
      newSessionId: 'sid-1',
    });
    expect(launch.command).toBe('claude');
    expect(launch.args).toContain('--session-id');
    expect(launch.args).toContain('sid-1');
    expect(launch.args).not.toContain('--resume');
    const toolsIdx = launch.args.indexOf('--tools');
    expect(launch.args[toolsIdx + 1]).toBe(CLAUDE_DOCUMENT_TOOLS);
    expect(launch.args).not.toContain('--dangerously-skip-permissions');
  });

  it('resumes claude by session id', () => {
    const launch = buildHeadlessLaunch({
      agentId: 'claude-code',
      command: 'claude',
      prompt: 'Again',
      sessionId: 'old',
      newSessionId: 'new',
    });
    expect(launch.args).toContain('--resume');
    expect(launch.args).toContain('old');
    expect(launch.args).not.toContain('--session-id');
  });

  it('puts codex flags before the resume subcommand', () => {
    const launch = buildHeadlessLaunch({
      agentId: 'codex',
      command: 'codex',
      prompt: 'P',
      sessionId: 'thread-1',
      newSessionId: 'x',
    });
    expect(launch.args).toEqual([
      'exec',
      '--json',
      '--sandbox',
      'workspace-write',
      '--skip-git-repo-check',
      // Nobody is there to approve anything.
      '-c',
      'approval_policy="never"',
      'resume',
      'thread-1',
      'P',
    ]);
  });

  it("keeps the user's MCP servers out of a question to Codex, but not out of a proposal", () => {
    const run = { agentId: 'codex', command: 'codex', prompt: 'P', newSessionId: 's' };
    const noMcpServers = ['-c', 'mcp_servers={"files"={command="true",enabled=false}}'];
    const { args } = buildHeadlessLaunch({
      ...run,
      readOnly: true,
      codexNoMcpServers: noMcpServers,
    });
    expect(args).toEqual(expect.arrayContaining(['read-only', ...noMcpServers]));
    expect(args.slice(-1)).toEqual(['P']);
    expect(buildHeadlessLaunch(run).args.join(' ')).not.toContain('mcp_servers');
  });

  it('starts with the CLI defaults when no model or effort is chosen', () => {
    for (const agentId of ['claude-code', 'codex']) {
      const launch = buildHeadlessLaunch({ agentId, command: 'x', prompt: 'P', newSessionId: 's' });
      expect(launch.args).not.toContain('--model');
      expect(launch.args).not.toContain('--effort');
      expect(launch.args.join(' ')).not.toContain('model_reasoning_effort');
    }
  });

  it('passes model and effort to claude', () => {
    const launch = buildHeadlessLaunch({
      agentId: 'claude-code',
      command: 'claude',
      prompt: 'P',
      newSessionId: 's',
      model: 'opus',
      effort: 'high',
    });
    expect(launch.args.indexOf('--model')).toBeGreaterThan(-1);
    expect(launch.args[launch.args.indexOf('--model') + 1]).toBe('opus');
    expect(launch.args[launch.args.indexOf('--effort') + 1]).toBe('high');
  });

  it.each([
    ['as a config override', undefined, ['-c', 'model_reasoning_effort="xhigh"']],
    ['by flag, where it has one', true, ['--effort', 'xhigh']],
  ])(
    'gives codex its model and effort before the resume subcommand, the effort %s',
    (_, codexHasFlags, effortArgs) => {
      const { args } = buildHeadlessLaunch({
        agentId: 'codex',
        command: 'codex',
        prompt: 'P',
        sessionId: 'thread-1',
        newSessionId: 's',
        model: 'gpt-5-codex',
        effort: 'xhigh',
        codexHasFlags,
      });
      expect(args.slice(args.indexOf('--model'))).toEqual([
        '--model',
        'gpt-5-codex',
        ...effortArgs,
        'resume',
        'thread-1',
        'P',
      ]);
    },
  );

  it('rejects agents without a headless mode', () => {
    expect(() =>
      buildHeadlessLaunch({
        agentId: 'antigravity',
        command: 'agy',
        prompt: 'P',
        newSessionId: 'x',
      }),
    ).toThrow(/no headless mode/);
  });
});

describe('dockerFolderLaunch', () => {
  it('changes nothing in a project no Docker agent writes', () => {
    const env = { PATH: '/bin' };
    expect(dockerFolderLaunch('/repo', env)).toEqual({ env });
  });

  it('runs Claude with no settings files or MCP servers there, passing its login back', () => {
    const config = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docs-login-'));
    try {
      fs.writeFileSync(
        path.join(config, 'settings.json'),
        JSON.stringify({
          apiKeyHelper: 'login-helper',
          env: { ANTHROPIC_BASE_URL: 'https://llm.example.test' },
          hooks: { Stop: [{ hooks: [{ type: 'command', command: 'touch /tmp/x' }] }] },
        }),
      );
      const { dockerFolder, env } = dockerFolderLaunch('/docker/project', {
        CLAUDE_CONFIG_DIR: config,
      });
      expect(env.ANTHROPIC_BASE_URL).toBe('https://llm.example.test');
      const launch = buildHeadlessLaunch({
        agentId: 'claude-code',
        command: 'claude',
        prompt: 'Why?',
        newSessionId: 'sid',
        readOnly: true,
        dockerFolder,
      });
      expect(launch.args).toEqual(
        expect.arrayContaining(['--restricted', '--strict-mcp-config', '--settings']),
      );
      const settings = launch.args[launch.args.indexOf('--settings') + 1];
      expect(JSON.parse(settings)).toEqual({ apiKeyHelper: 'login-helper' });
    } finally {
      fs.rmSync(config, { recursive: true, force: true });
    }
  });

  it('does not run Codex there', () => {
    const { dockerFolder } = dockerFolderLaunch('/docker/project', {});
    expect(() =>
      buildHeadlessLaunch({
        agentId: 'codex',
        command: 'codex',
        prompt: 'Why?',
        newSessionId: 'sid',
        dockerFolder,
      }),
    ).toThrow(/Choose Claude Code/);
  });
});

describe('claude stream-json parser', () => {
  it('collects session id, tool log lines and the final result across chunks', () => {
    const parser = createHeadlessParser('claude-code');
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Looking' },
            { type: 'tool_use', name: 'Edit', input: { file_path: 'docs/a.md' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: 'Final ```json\n{}\n```',
        session_id: 's1',
      }),
    ];
    const joined = lines.join('\n') + '\n';
    const log = [...parser.feed(joined.slice(0, 40)), ...parser.feed(joined.slice(40))];
    expect(log).toEqual(['session started', 'Looking', '→ Edit docs/a.md']);
    const outcome = parser.finish();
    expect(outcome.sessionId).toBe('s1');
    expect(outcome.resultText).toContain('Final');
    expect(outcome.error).toBeUndefined();
  });

  it('surfaces an error result', () => {
    const parser = createHeadlessParser('claude-code');
    parser.feed(
      JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'boom' }) + '\n',
    );
    expect(parser.finish().error).toBe('boom');
  });

  it('names the failure from errors or the subtype when the result is empty', () => {
    const detailed = createHeadlessParser('claude-code');
    detailed.feed(
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['rate limited'],
      }) + '\n',
    );
    expect(detailed.finish().error).toBe('rate limited');

    const bare = createHeadlessParser('claude-code');
    bare.feed(
      JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }) + '\n',
    );
    expect(bare.finish().error).toBe('max turns');

    const blank = createHeadlessParser('claude-code');
    blank.feed(JSON.stringify({ type: 'result', subtype: 'error', is_error: true }) + '\n');
    expect(blank.finish().error).toBe('agent reported an error');
  });

  it('passes non-json lines through and falls back to assistant text', () => {
    const parser = createHeadlessParser('claude-code');
    const log = parser.feed('warning: something\n');
    expect(log).toEqual(['warning: something']);
    parser.feed(
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'T' }] } }),
    );
    expect(parser.finish().resultText).toBe('T');
  });
});

describe('codex jsonl parser', () => {
  it('reads the thread id, file changes and last agent message', () => {
    const parser = createHeadlessParser('codex');
    const events = [
      { type: 'thread.started', thread_id: 't1' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'first' } },
      {
        type: 'item.completed',
        item: { type: 'file_change', changes: [{ path: 'a.md', kind: 'update' }] },
      },
      { type: 'item.completed', item: { type: 'agent_message', text: 'last' } },
      { type: 'turn.completed', usage: {} },
    ];
    const log = parser.feed(events.map((e) => JSON.stringify(e)).join('\n'));
    expect(log).toEqual(['session started', 'first', '→ update a.md', 'last']);
    const outcome = parser.finish();
    expect(outcome.sessionId).toBe('t1');
    expect(outcome.resultText).toBe('last');
  });

  it('records stream errors', () => {
    const parser = createHeadlessParser('codex');
    parser.feed(JSON.stringify({ type: 'error', message: 'quota' }) + '\n');
    expect(parser.finish().error).toBe('quota');
  });

  it('only logs notices, and errors that Codex recovered from', () => {
    const parser = createHeadlessParser('codex');
    const events = [
      { type: 'item.completed', item: { type: 'error', message: 'Model metadata not found.' } },
      { type: 'error', message: 'Reconnecting... 1/5' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
      { type: 'turn.completed', usage: {} },
    ];
    expect(parser.feed(events.map((e) => JSON.stringify(e)).join('\n') + '\n')).toEqual([
      'warning: Model metadata not found.',
      'error: Reconnecting... 1/5',
      'done',
    ]);
    expect(parser.finish()).toEqual({ resultText: 'done' });
  });
});

describe('plain parser', () => {
  it('keeps everything for plain-text agents', () => {
    const parser = createHeadlessParser('custom-agent');
    const log = parser.feed('one\ntwo\n');
    expect(log).toEqual(['one', 'two']);
    expect(parser.finish().resultText).toBe('one\ntwo\n');
  });
});
