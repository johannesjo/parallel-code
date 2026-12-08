import { beforeEach, describe, expect, it, vi } from 'vitest';

const { typeIntoAgent, spawnProgramForTask, pushTask, invoke, openTeleportTask } = vi.hoisted(
  () => ({
    openTeleportTask: vi.fn(),
    typeIntoAgent: vi.fn(() => Promise.resolve()),
    spawnProgramForTask: vi.fn(() => 'shell-1'),
    pushTask: vi.fn(() => Promise.resolve()),
    invoke: vi.fn((_channel: string, _args?: unknown): Promise<unknown> => Promise.resolve([])),
  }),
);
vi.mock('./tasks', () => ({ typeIntoAgent, spawnProgramForTask, pushTask }));
vi.mock('./navigation', () => ({ openTeleportTask }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose = vi.fn();
  },
}));

import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { noteCloudTerminalOutput } from './cloud-session-links';
import { setStore, store } from './core';
import {
  bringBackCloudSession,
  bringBackCloudSessionId,
  cloudHandoffCommand,
  cloudHandoffForMobile,
  cloudHandoffPrompt,
  commitForCloudHandoff,
  NewFilesSinceShownError,
  loadCloudHandoffFacts,
  remoteControlAgent,
  runRemoteControl,
  startCloudHandoffFromMobile,
  startCloudSession,
} from './claude-cloud';
import type { Agent, Task } from './types';

function setup(opts: { command?: string; status?: 'running' | 'exited'; task?: Partial<Task> }) {
  // Replaced, not merged, so one test's fields never leak into the next.
  setStore(
    produce((s) => {
      s.agents['agent-1'] = {
        id: 'agent-1',
        def: { id: 'x', command: opts.command ?? 'claude' },
        status: opts.status ?? 'running',
        generation: 1,
      } as unknown as Agent;
      s.tasks['task-1'] = {
        id: 'task-1',
        name: 'Fix login',
        agentIds: ['agent-1'],
        ...opts.task,
      } as unknown as Task;
    }),
  );
  return store.tasks['task-1'];
}

describe('Remote Control', () => {
  beforeEach(() => typeIntoAgent.mockClear());

  it('is offered only for a running Claude terminal', () => {
    expect(remoteControlAgent(setup({}))?.id).toBe('agent-1');
    expect(remoteControlAgent(setup({ command: 'codex' }))).toBeNull();
    expect(remoteControlAgent(setup({ status: 'exited' }))).toBeNull();
    expect(remoteControlAgent(setup({ task: { dockerMode: true } }))).toBeNull();
    expect(remoteControlAgent(setup({ task: { closingStatus: 'closing' } }))).toBeNull();
  });

  it('connects named after the task, then opens the status panel', async () => {
    setup({});
    await runRemoteControl('task-1');
    await runRemoteControl('task-1');
    expect(typeIntoAgent.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      '/remote-control Fix login',
      '/remote-control',
    ]);
  });

  it('connects again after the agent restarts', async () => {
    setup({});
    await runRemoteControl('task-1');
    setStore('agents', 'agent-1', 'generation', 2);
    await runRemoteControl('task-1');
    expect((typeIntoAgent.mock.calls[1] as unknown[])[2]).toBe('/remote-control Fix login');
  });
});

it('types nothing while the user has a draft in the agent terminal', async () => {
  typeIntoAgent.mockClear();
  setup({ task: { terminalInputPending: true } });
  await runRemoteControl('task-1');
  expect(typeIntoAgent).not.toHaveBeenCalled();
});

describe('cloud handoff', () => {
  beforeEach(() => spawnProgramForTask.mockClear());

  it("uses the lead agent's own Claude command", () => {
    expect(cloudHandoffCommand(setup({ command: '/opt/bin/claude' }))).toBe('/opt/bin/claude');
  });

  it('is not offered for other agents, Docker tasks or closing tasks', () => {
    expect(cloudHandoffCommand(setup({ command: 'codex' }))).toBeNull();
    expect(cloudHandoffCommand(setup({ task: { dockerMode: true } }))).toBeNull();
    expect(cloudHandoffCommand(setup({ task: { closingStatus: 'closing' } }))).toBeNull();
  });

  it('runs claude --cloud with the prompt in a task terminal', () => {
    setup({});
    setStore('agentEnvFiles', 'x', 'CLAUDE_CONFIG_DIR=/home/me/.claude-work');
    startCloudSession('task-1', ' Keep going ');
    expect(spawnProgramForTask).toHaveBeenCalledWith('task-1', {
      command: 'claude',
      args: ['--cloud=Keep going'],
      envFile: 'CLAUDE_CONFIG_DIR=/home/me/.claude-work',
    });
  });

  it('keeps the session link the cloud terminal prints, and only from that terminal', () => {
    setup({});
    startCloudSession('task-1', 'Keep going');
    const link = 'View it at https://claude.ai/code/session_01AbC-d_9xxxxxxxxxxxxxxxxx\r\n';
    noteCloudTerminalOutput('other-shell', { tail: link, chunk: link });
    expect(store.tasks['task-1'].cloudSessionId).toBeUndefined();
    noteCloudTerminalOutput('shell-1', { tail: link, chunk: link });
    expect(store.tasks['task-1'].cloudSessionId).toBe('session_01AbC-d_9xxxxxxxxxxxxxxxxx');
  });
});

describe('bringing a cloud session back', () => {
  beforeEach(() => {
    openTeleportTask.mockClear();
    spawnProgramForTask.mockClear();
  });

  it('opens a new task of the same project that teleports the recorded session', () => {
    setup({ task: { cloudSessionId: 'session_abc', projectId: 'p1' } });
    bringBackCloudSession('task-1');
    expect(openTeleportTask).toHaveBeenCalledWith('session_abc', 'p1');
    expect(spawnProgramForTask).not.toHaveBeenCalled();
  });

  it('is offered only once a session was recorded', () => {
    expect(bringBackCloudSessionId(setup({}))).toBeNull();
    bringBackCloudSession('task-1');
    expect(openTeleportTask).not.toHaveBeenCalled();
    expect(bringBackCloudSessionId(setup({ task: { cloudSessionId: 'session_a' } }))).toBe(
      'session_a',
    );
  });
});

function gitFacts(facts: { uncommitted?: string[]; commits?: string[]; files?: string[] }) {
  invoke.mockImplementation((channel: string) => {
    if (channel === IPC.GetUncommittedChangedFiles)
      return Promise.resolve(
        (facts.uncommitted ?? []).map((path) => ({
          path,
          status: path.startsWith('new-') ? '?' : 'M',
        })),
      );
    if (channel === IPC.GetBranchCommits)
      return Promise.resolve((facts.commits ?? []).map((message) => ({ hash: 'h', message })));
    if (channel === IPC.GetChangedFiles)
      return Promise.resolve(
        (facts.files ?? []).map((path) => ({ path, lines_added: 1, lines_removed: 0 })),
      );
    return Promise.resolve(undefined);
  });
}

describe('handoff facts', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('reads the branch and the uncommitted changes into the prompt', async () => {
    gitFacts({ uncommitted: ['a.ts', 'b.ts'], commits: ['feat: sso'], files: ['src/x.ts'] });
    const facts = await loadCloudHandoffFacts(setup({ task: { gitIsolation: 'worktree' } }));
    expect(facts.uncommitted).toEqual({ count: 2, untracked: 0, paths: ['a.ts', 'b.ts'] });
    expect(cloudHandoffPrompt(facts, false)).toContain('- feat: sso');
    expect(cloudHandoffPrompt(facts, false)).not.toContain('not committed');
    expect(cloudHandoffPrompt(facts, true)).toContain('not committed');
  });

  it('leaves out what git cannot tell, without failing', async () => {
    invoke.mockImplementation(() => Promise.reject(new Error('not a git repository')));
    const facts = await loadCloudHandoffFacts(setup({ task: { gitIsolation: 'worktree' } }));
    expect(facts.uncommitted.count).toBe(0);
    expect(cloudHandoffPrompt(facts, true)).toBe(
      'Continue this task: Fix login\n\nThe branch has the work so far.',
    );
  });
});

describe('committing for a handoff', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('commits nothing when the agent already committed everything', async () => {
    gitFacts({});
    expect(await commitForCloudHandoff(setup({ task: { worktreePath: '/wt' } }), [])).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
  });

  it('says how to go on when the commit fails', async () => {
    invoke.mockImplementation((channel: string) =>
      channel === IPC.CommitAll
        ? Promise.reject(new Error('husky - pre-commit hook exited with code 1'))
        : Promise.resolve([{ path: 'a.ts', status: 'M' }]),
    );
    await expect(commitForCloudHandoff(setup({}), [])).rejects.toThrow(
      'pre-commit hook exited with code 1. Commit the changes yourself, or untick the commit',
    );
  });

  it('never commits a new file the user was not shown', async () => {
    const task = setup({ task: { worktreePath: '/wt' } });
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.GetUncommittedChangedFiles
          ? [
              { path: 'a.ts', status: 'M' },
              { path: 'seen.md', status: '?' },
              { path: '.env.local', status: '?' },
            ]
          : [],
      ),
    );

    await expect(commitForCloudHandoff(task, ['seen.md'])).rejects.toThrow(
      'New file .env.local appeared since this opened',
    );
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());

    expect(await commitForCloudHandoff(task, ['seen.md', '.env.local'])).toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      IPC.CommitAll,
      expect.objectContaining({ worktreePath: '/wt', shownPaths: ['seen.md', '.env.local'] }),
    );
  });

  // An agent can stage a file as well as create one: the push publishes either.
  it('counts a staged new file as new, and never commits one the user was not shown', async () => {
    const task = setup({ task: { worktreePath: '/wt', gitIsolation: 'worktree' } });
    const files = [
      { path: 'a.ts', status: 'M' },
      { path: 'seen.md', status: 'A' },
    ];
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(channel === IPC.GetUncommittedChangedFiles ? files : []),
    );
    const facts = await loadCloudHandoffFacts(task);
    expect(facts.uncommitted.untracked).toBe(1);
    expect(facts.shownPaths).toEqual(['a.ts', 'seen.md']);

    files.push({ path: '.env', status: 'A' });
    await expect(commitForCloudHandoff(task, facts.shownPaths)).rejects.toThrow(
      'New file .env appeared since this opened',
    );
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
  });

  // A file can appear after the read above, or a read that failed list none.
  it('shows the new files when the commit finds one as it stages', async () => {
    invoke.mockImplementation((channel: string) =>
      channel === IPC.CommitAll
        ? Promise.reject(
            new Error(
              "Error invoking remote method 'commit_all': Error: New files appeared since they were shown: late.txt",
            ),
          )
        : Promise.resolve([{ path: 'a.ts', status: 'M' }]),
    );
    const refused = commitForCloudHandoff(setup({}), []);
    await expect(refused).rejects.toBeInstanceOf(NewFilesSinceShownError);
    await expect(refused).rejects.toThrow(
      'New files appeared since they were shown: late.txt. Look them over',
    );
  });
});

describe('cloud handoff from a phone', () => {
  beforeEach(() => {
    spawnProgramForTask.mockClear();
    pushTask.mockReset();
    pushTask.mockResolvedValue(undefined);
    invoke.mockReset();
    gitFacts({});
  });

  it('offers the default prompt and a push for a worktree Claude task', async () => {
    setup({
      task: { branchName: 'task/fix-login', gitIsolation: 'worktree', cloudSessionId: 'session_a' },
    });
    const plain = 'Continue this task: Fix login\n\nThe branch has the work so far.';
    expect(await cloudHandoffForMobile('task-1')).toEqual({
      available: true,
      prompt: plain,
      prompts: { committing: plain, leavingBehind: plain },
      branchName: 'task/fix-login',
      canPush: true,
      uncommitted: { count: 0, untracked: 0, paths: [] },
      sessionUrl: 'https://claude.ai/code/session_a',
    });
  });

  it('leaves new files out by default, so the default prompt warns', async () => {
    setup({ task: { gitIsolation: 'worktree' } });
    gitFacts({ uncommitted: ['a.ts', 'new-secret.env'] });
    const handoff = await cloudHandoffForMobile('task-1');
    if (!handoff.available) throw new Error('unavailable');
    expect(handoff.uncommitted).toMatchObject({ count: 2, untracked: 1 });
    expect(handoff.prompt).toBe(handoff.prompts?.leavingBehind);
    expect(handoff.prompts?.leavingBehind).toContain('not committed');
    expect(handoff.prompts?.committing).not.toContain('not committed');
  });

  it('says why another agent or a missing task cannot continue in the cloud', async () => {
    setup({ command: 'codex' });
    expect((await cloudHandoffForMobile('task-1')).available).toBe(false);
    expect((await cloudHandoffForMobile('missing')).available).toBe(false);
  });

  it('commits the uncommitted changes before the push when asked', async () => {
    setup({ task: { gitIsolation: 'worktree', worktreePath: '/wt' } });
    const order: string[] = [];
    invoke.mockImplementation((channel: string) => {
      order.push(channel);
      return Promise.resolve(channel === IPC.GetUncommittedChangedFiles ? [{ path: 'a.ts' }] : []);
    });
    pushTask.mockImplementation(() => {
      order.push('push');
      return Promise.resolve();
    });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Go', push: true, commit: true });
    expect(order.indexOf(IPC.CommitAll)).toBeGreaterThan(-1);
    expect(order.indexOf(IPC.CommitAll)).toBeLessThan(order.indexOf('push'));
    expect(invoke).toHaveBeenCalledWith(
      IPC.CommitAll,
      expect.objectContaining({ worktreePath: '/wt' }),
    );
  });

  it('never commits a new file that appeared after the phone was shown the handoff', async () => {
    setup({ task: { gitIsolation: 'worktree', worktreePath: '/wt' } });
    gitFacts({ uncommitted: ['a.ts'] });
    await cloudHandoffForMobile('task-1');
    gitFacts({ uncommitted: ['a.ts', 'new-secret.env'] });

    await expect(
      startCloudHandoffFromMobile('task-1', { prompt: 'Go', push: true, commit: true }),
    ).rejects.toThrow('New file new-secret.env appeared since this opened');
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
    expect(pushTask).not.toHaveBeenCalled();
    expect(spawnProgramForTask).not.toHaveBeenCalled();
  });

  it('starts nothing when the commit is refused', async () => {
    setup({ task: { gitIsolation: 'worktree', worktreePath: '/wt' } });
    invoke.mockImplementation((channel: string) =>
      channel === IPC.CommitAll
        ? Promise.reject(new Error('commit-msg hook failed'))
        : Promise.resolve(channel === IPC.GetUncommittedChangedFiles ? [{ path: 'a.ts' }] : []),
    );
    await expect(
      startCloudHandoffFromMobile('task-1', { prompt: 'Go', push: true, commit: true }),
    ).rejects.toThrow('commit-msg hook failed');
    expect(pushTask).not.toHaveBeenCalled();
    expect(spawnProgramForTask).not.toHaveBeenCalled();
  });

  it('does not commit when nothing is uncommitted or the phone did not ask', async () => {
    setup({ task: { gitIsolation: 'worktree', worktreePath: '/wt' } });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Go', push: true, commit: true });
    gitFacts({ uncommitted: ['a.ts'] });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Go', push: true, commit: false });
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
  });

  it('pushes the branch before starting the session', async () => {
    setup({ task: { gitIsolation: 'worktree' } });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: true });
    expect(pushTask).toHaveBeenCalledWith('task-1', expect.anything());
    expect(spawnProgramForTask).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({ args: ['--cloud=Keep going'] }),
    );
  });

  it('starts nothing when the push fails', async () => {
    setup({ task: { gitIsolation: 'worktree' } });
    pushTask.mockRejectedValueOnce(new Error('rejected (non-fast-forward)'));
    await expect(
      startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: true }),
    ).rejects.toThrow('non-fast-forward');
    expect(spawnProgramForTask).not.toHaveBeenCalled();
  });

  it('skips the push when not asked, or for a task without its own branch', async () => {
    setup({ task: { gitIsolation: 'worktree' } });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: false });
    setup({ task: { gitIsolation: 'direct' } });
    await startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: true });
    expect(pushTask).not.toHaveBeenCalled();
    expect(spawnProgramForTask).toHaveBeenCalledTimes(2);
  });

  it('refuses a second start while the first push is still running', async () => {
    setup({ task: { gitIsolation: 'worktree' } });
    let finishPush = () => {};
    pushTask.mockImplementationOnce(() => new Promise<void>((resolve) => (finishPush = resolve)));
    const first = startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: true });
    await expect(
      startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: true }),
    ).rejects.toThrow('already starting');
    finishPush();
    await first;
    expect(spawnProgramForTask).toHaveBeenCalledTimes(1);
  });

  it('refuses a task that cannot continue in the cloud', async () => {
    setup({ task: { dockerMode: true } });
    await expect(
      startCloudHandoffFromMobile('task-1', { prompt: 'Keep going', push: false }),
    ).rejects.toThrow();
    expect(spawnProgramForTask).not.toHaveBeenCalled();
  });
});
