import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/dialog', () => ({
  confirm: vi.fn(),
  openDialog: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
}));

vi.mock('./tasks', () => ({
  closeTask: vi.fn(),
}));

vi.mock('./github-list-storage', () => ({
  forgetGitHubLists: vi.fn(),
}));

import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from './core';
import {
  addProject,
  addQuickEditProject,
  delegationPolicy,
  isProjectMissing,
  relinkProject,
  removeProject,
  pickAndAddProject,
  updateProject,
  updateProjectCoordination,
} from './projects';
import { openDialog } from '../lib/dialog';
import type { Task } from './types';

describe('pickAndAddProject', () => {
  afterEach(() => {
    setStore({ projects: [] });
    vi.resetAllMocks();
  });

  it('opens one folder dialog however often it is asked while one is open', async () => {
    let choose: (path: string | null) => void = () => undefined;
    vi.mocked(openDialog).mockReturnValueOnce(new Promise((r) => (choose = r)));
    const first = pickAndAddProject();
    expect(await pickAndAddProject()).toBeNull();
    choose(null);
    expect(await first).toBeNull();
    expect(openDialog).toHaveBeenCalledTimes(1);

    vi.mocked(openDialog).mockResolvedValueOnce(null);
    await pickAndAddProject();
    expect(openDialog).toHaveBeenCalledTimes(2);
  });

  it('names a Windows folder after its last part', async () => {
    vi.mocked(openDialog).mockResolvedValueOnce('C:\\Users\\me\\weather-app');
    vi.mocked(invoke).mockResolvedValue(true);
    const id = await pickAndAddProject();
    expect(store.projects.find((p) => p.id === id)?.name).toBe('weather-app');
  });
});

describe('relinkProject', () => {
  afterEach(() => {
    setStore({ projects: [], missingProjectIds: {} });
    vi.clearAllMocks();
  });

  it('clears the missing mark once the project points at a folder that exists', async () => {
    setStore('projects', [{ id: 'app', name: 'App', path: '/moved', color: '' }]);
    setStore('missingProjectIds', { app: true, other: true });
    vi.mocked(openDialog).mockResolvedValue('/found');
    vi.mocked(invoke).mockResolvedValue(true);

    expect(await relinkProject('app')).toBe(true);
    expect(isProjectMissing('app')).toBe(false);
    expect(isProjectMissing('other')).toBe(true);
  });

  it('tells the main process whether the relinked folder can take tasks', async () => {
    setStore('projects', [{ id: 'app', name: 'App', path: '/moved', color: '', isGitRepo: false }]);
    vi.mocked(openDialog).mockResolvedValue('/found');
    vi.mocked(invoke).mockResolvedValue(true);

    await relinkProject('app');

    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'projectPolicy',
      policy: expect.objectContaining({ projectId: 'app', takesTasks: true }),
    });
  });
});

describe('relinkProject tasks', () => {
  afterEach(() => {
    setStore({ projects: [], tasks: {}, agents: {}, notification: null });
    vi.clearAllMocks();
  });

  function task(id: string, worktreePath: string, extra: Partial<Task> = {}): Task {
    return {
      id,
      projectId: 'app',
      name: id,
      worktreePath,
      branchName: id,
      gitIsolation: 'worktree',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      ...extra,
    };
  }

  /** Links the project `app` to /new while the main process finds the worktrees at `places`. */
  async function relink(tasks: Task[], places: unknown): Promise<void> {
    setStore('projects', [{ id: 'app', name: 'App', path: '/old', color: '' }]);
    setStore('tasks', Object.fromEntries(tasks.map((t) => [t.id, t])));
    vi.mocked(openDialog).mockResolvedValue('/new');
    vi.mocked(invoke).mockImplementation(async (channel) => {
      if (channel !== IPC.RelocateWorktrees) return true;
      if (places instanceof Error) throw places;
      return places;
    });
    expect(await relinkProject('app')).toBe(true);
  }

  it('takes tasks that work in the project folder itself along', async () => {
    await relink(
      [
        task('direct', '/old', { gitIsolation: 'direct' }),
        task('plain', '/old', { gitIsolation: 'none' }),
        task('elsewhere', '/other', { gitIsolation: 'direct', projectId: 'other' }),
      ],
      [],
    );
    expect(store.tasks.direct.worktreePath).toBe('/new');
    expect(store.tasks.plain.worktreePath).toBe('/new');
    expect(store.tasks.elsewhere.worktreePath).toBe('/other');
  });

  it('points worktree tasks at the place their worktree has now', async () => {
    await relink(
      [
        task('one', '/old/.worktrees/one'),
        task('two', '/old/.worktrees/two', { dockerMode: true }),
      ],
      ['/new/.worktrees/one', '/new/.worktrees/two'],
    );
    expect(invoke).toHaveBeenCalledWith(IPC.RelocateWorktrees, {
      projectRoot: '/new',
      worktrees: [
        { path: '/old/.worktrees/one', docker: false },
        { path: '/old/.worktrees/two', docker: true },
      ],
      dockerCheckout: false,
    });
    expect(store.tasks.one.worktreePath).toBe('/new/.worktrees/one');
    expect(store.tasks.two.worktreePath).toBe('/new/.worktrees/two');
    expect(store.notification).toContain('Restart Parallel Code');
    expect(store.notification).toContain('Claude starts new conversations');
  });

  it('names the tasks whose worktree is not in the new folder and leaves them alone', async () => {
    await relink(
      [task('one', '/old/.worktrees/one'), task('two', '/old/.worktrees/two')],
      ['/new/.worktrees/one', null],
    );
    expect(store.tasks.one.worktreePath).toBe('/new/.worktrees/one');
    expect(store.tasks.two.worktreePath).toBe('/old/.worktrees/two');
    expect(store.notification).toContain('two');
    expect(store.notification).not.toContain('one,');
  });

  it('still links the project when the worktrees cannot be looked up', async () => {
    await relink([task('one', '/old/.worktrees/one')], new Error('not a repository'));
    expect(store.projects[0].path).toBe('/new');
    expect(store.tasks.one.worktreePath).toBe('/old/.worktrees/one');
    expect(store.notification).toContain('one');
  });

  it('does not give a task the worktree another task already has', async () => {
    await relink(
      [
        task('one', '/old/.worktrees/one'),
        task('imported', '/new/.worktrees/one', { projectId: 'other' }),
      ],
      ['/new/.worktrees/one'],
    );
    expect(store.tasks.one.worktreePath).toBe('/old/.worktrees/one');
  });

  it('says nothing about a restart when no task changed folder', async () => {
    await relink([task('one', '/outside/one', { externalWorktree: true })], ['/outside/one']);
    expect(store.tasks.one.worktreePath).toBe('/outside/one');
    expect(store.notification).toBeNull();
  });
});

describe('relinkProject document terminals', () => {
  afterEach(() => {
    setStore({ projects: [], tasks: {}, agents: {}, activeDocumentProjectId: null });
    vi.clearAllMocks();
  });

  it('stops old sessions and updates the hidden task without losing its draft', async () => {
    setStore('projects', [
      {
        id: 'docs',
        name: 'Docs',
        path: '/old',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
      },
    ]);
    setStore('tasks', 'doc-agent-docs', {
      id: 'doc-agent-docs',
      projectId: 'docs',
      name: 'Docs',
      worktreePath: '/old',
      branchName: '',
      agentIds: ['a'],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      promptDraft: 'Keep this draft',
    });
    setStore('agents', 'a', {
      id: 'a',
      taskId: 'doc-agent-docs',
      def: {
        id: 'codex',
        name: 'Codex',
        command: 'codex',
        args: [],
        resume_args: ['resume', '--last'],
        skip_permissions_args: [],
        description: '',
      },
      resumed: true,
      attachExisting: true,
      generation: 2,
      status: 'exited',
      exitCode: 1,
      signal: null,
      lastOutput: ['old output'],
    });
    vi.mocked(openDialog).mockResolvedValue('/new');
    vi.mocked(invoke).mockImplementation(async (channel) => {
      if (channel === IPC.KillAgent) expect(store.projects[0].path).toBe('/old');
      return true;
    });
    expect(await relinkProject('docs')).toBe(true);
    expect(invoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: 'a' });
    expect(store.tasks['doc-agent-docs']).toMatchObject({
      worktreePath: '/new',
      promptDraft: 'Keep this draft',
    });
    expect(store.agents.a).toMatchObject({
      resumed: false,
      attachExisting: false,
      generation: 3,
      status: 'running',
      exitCode: null,
      lastOutput: [],
    });
  });

  it('does not change folders when an old session cannot be stopped', async () => {
    setStore('projects', [
      {
        id: 'docs',
        name: 'Docs',
        path: '/old',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
      },
    ]);
    setStore('tasks', 'doc-agent-docs', {
      id: 'doc-agent-docs',
      projectId: 'docs',
      name: 'Docs',
      worktreePath: '/old',
      branchName: '',
      agentIds: ['a'],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
    });
    vi.mocked(openDialog).mockResolvedValue('/new');
    vi.mocked(invoke).mockImplementation(async (channel) => {
      if (channel === IPC.KillAgent) throw new Error('Cannot stop session');
      return true;
    });
    await expect(relinkProject('docs')).rejects.toThrow('Cannot stop session');
    expect(store.projects[0].path).toBe('/old');
    expect(store.tasks['doc-agent-docs'].worktreePath).toBe('/old');
  });
});

// Moving a project starts the pane on a fresh conversation (`resumed = false`),
// which means the relaunch passes `--session-id`. Claude rejects that flag for
// a session that already exists, so carrying the old id across the move would
// stop the pane launching at all.
describe('relinkProject session ids', () => {
  afterEach(() => {
    setStore({ projects: [], tasks: {}, agents: {}, activeDocumentProjectId: null });
    vi.clearAllMocks();
  });

  function seed(command: string, sessionId: string | undefined) {
    setStore('projects', [
      {
        id: 'docs',
        name: 'Docs',
        path: '/old',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
      },
    ]);
    setStore('tasks', 'doc-agent-docs', {
      id: 'doc-agent-docs',
      projectId: 'docs',
      name: 'Docs',
      worktreePath: '/old',
      branchName: '',
      agentIds: ['a'],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      agentSessionIds: sessionId ? { a: sessionId } : undefined,
    } as unknown as Task);
    setStore('agents', 'a', {
      id: 'a',
      taskId: 'doc-agent-docs',
      def: {
        id: 'claude',
        name: 'Claude',
        command,
        args: [],
        resume_args: [],
        skip_permissions_args: [],
        description: '',
      },
      resumed: true,
      generation: 1,
      status: 'exited',
      exitCode: 1,
      signal: null,
      lastOutput: [],
    });
    vi.mocked(openDialog).mockResolvedValue('/new');
    vi.mocked(invoke).mockResolvedValue(true);
  }

  it('replaces the id the pane already used', async () => {
    const used = 'fb4f2bc6-62d9-4b29-a795-240caf2fc459';
    seed('claude', used);
    expect(await relinkProject('docs')).toBe(true);
    const after = store.tasks['doc-agent-docs'].agentSessionIds?.a;
    expect(after).toEqual(expect.any(String));
    expect(after).not.toBe(used);
  });

  it('gives a pane that had no id one to use', async () => {
    seed('claude', undefined);
    expect(await relinkProject('docs')).toBe(true);
    expect(store.tasks['doc-agent-docs'].agentSessionIds?.a).toEqual(expect.any(String));
  });

  it('drops the prompts sent to the conversation it replaced', async () => {
    seed('claude', undefined);
    setStore('tasks', 'doc-agent-docs', {
      lastPrompt: 'old',
      promptHistory: [{ text: 'old', agentId: 'a' }],
    });
    expect(await relinkProject('docs')).toBe(true);
    expect(store.tasks['doc-agent-docs'].promptHistory).toBeUndefined();
    expect(store.tasks['doc-agent-docs'].lastPrompt).toBe('');
  });

  // Codex assigns its own, so an id invented here would name a session that
  // never existed.
  it('leaves a Codex pane without one', async () => {
    seed('codex', undefined);
    expect(await relinkProject('docs')).toBe(true);
    expect(store.tasks['doc-agent-docs'].agentSessionIds?.a).toBeUndefined();
  });
});

describe('updateProject', () => {
  afterEach(() => {
    setStore('projects', []);
    vi.mocked(invoke).mockReset();
  });

  it('clears the configured coverage report path when undefined is provided', () => {
    setStore('projects', [
      {
        id: 'p1',
        name: 'Project',
        path: '/repo',
        color: 'hsl(0, 70%, 75%)',
        coverageReportPath: 'coverage/lcov.info',
      },
    ]);

    updateProject('p1', { coverageReportPath: undefined });

    expect(store.projects[0]?.coverageReportPath).toBeUndefined();
  });

  it('clears the default base branch when undefined is provided', () => {
    setStore('projects', [
      {
        id: 'p1',
        name: 'Project',
        path: '/repo',
        color: 'hsl(0, 70%, 75%)',
        defaultBaseBranch: 'main',
      },
    ]);

    updateProject('p1', { defaultBaseBranch: undefined });

    expect(store.projects[0]?.defaultBaseBranch).toBeUndefined();
  });

  it('sets an icon and clears it when undefined is provided', () => {
    setStore('projects', [{ id: 'p1', name: 'Project', path: '/repo', color: 'hsl(0, 70%, 75%)' }]);

    updateProject('p1', { icon: 'terminal' });
    expect(store.projects[0]?.icon).toBe('terminal');

    updateProject('p1', { icon: undefined });
    expect(store.projects[0]?.icon).toBeUndefined();
  });

  it('hands saved or cleared worktree settings to the main process', () => {
    setStore('projects', [{ id: 'p1', name: 'Project', path: '/repo', color: 'hsl(0, 70%, 75%)' }]);
    vi.mocked(invoke).mockResolvedValue(undefined);

    updateProject('p1', { worktreeTeardownScript: 'docker compose down' });
    expect(invoke).toHaveBeenCalledWith(IPC.SetProjectWorktreeSettings, {
      projectId: 'p1',
      teardownScript: 'docker compose down',
      includes: undefined,
    });

    updateProject('p1', { worktreeIncludes: [{ name: 'node_modules', mode: 'copy' }] });
    expect(invoke).toHaveBeenLastCalledWith(IPC.SetProjectWorktreeSettings, {
      projectId: 'p1',
      teardownScript: 'docker compose down',
      includes: [{ name: 'node_modules', mode: 'copy' }],
    });

    // Whitespace-only is stored as no script, and that is what is pushed.
    updateProject('p1', { worktreeTeardownScript: '   ' });
    expect(invoke).toHaveBeenLastCalledWith(IPC.SetProjectWorktreeSettings, {
      projectId: 'p1',
      teardownScript: undefined,
      includes: [{ name: 'node_modules', mode: 'copy' }],
    });
  });

  it('hands a changed branch pattern to the main process, which names sub-tasks', () => {
    setStore('projects', [{ id: 'p1', name: 'Project', path: '/repo', color: 'hsl(0, 70%, 75%)' }]);
    vi.mocked(invoke).mockClear().mockResolvedValue(undefined);

    updateProject('p1', { branchPrefix: 'Feature/{name}' });
    expect(invoke).toHaveBeenLastCalledWith(IPC.SetProjectWorktreeSettings, {
      projectId: 'p1',
      teardownScript: undefined,
      includes: undefined,
      branchPrefix: 'feature/{name}',
    });
  });
});

describe('updateProject suspend and resume scripts', () => {
  it('stores them, a blank one as none, and leaves the main process settings alone', () => {
    setStore('projects', [{ id: 'p1', name: 'Project', path: '/repo', color: 'hsl(0, 70%, 75%)' }]);
    vi.mocked(invoke).mockClear().mockResolvedValue(undefined);

    updateProject('p1', {
      worktreeSuspendScript: 'docker compose stop',
      worktreeResumeScript: 'docker compose start',
    });
    expect(store.projects[0]).toMatchObject({
      worktreeSuspendScript: 'docker compose stop',
      worktreeResumeScript: 'docker compose start',
    });
    // The renderer sends them with each minimize and restore.
    expect(invoke).not.toHaveBeenCalledWith(IPC.SetProjectWorktreeSettings, expect.anything());

    updateProject('p1', { worktreeSuspendScript: '   ' });
    expect(store.projects[0].worktreeSuspendScript).toBeUndefined();
    expect(store.projects[0].worktreeResumeScript).toBe('docker compose start');
  });
});

describe('updateProject verify command', () => {
  const project = (id: string, verifyCommand?: string) => ({
    id,
    name: id,
    path: `/${id}`,
    color: 'hsl(0, 70%, 75%)',
    verifyCommand,
  });
  const coordinator = (
    id: string,
    projectId: string,
    mcpStartupStatus: Task['mcpStartupStatus'],
  ): Task => ({
    id,
    name: id,
    projectId,
    branchName: `task/${id}`,
    worktreePath: `/${projectId}/.worktrees/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    coordinatorMode: true,
    mcpStartupStatus,
  });

  afterEach(() => {
    setStore('projects', []);
    setStore(
      produce((s) => {
        s.tasks = {};
      }),
    );
    vi.mocked(invoke).mockReset();
  });

  it('pushes a changed command to the ready coordinators of that project only', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [project('p1', 'npm test'), project('p2', 'npm test')]);
    setStore('tasks', {
      ready: coordinator('ready', 'p1', 'ready'),
      pending: coordinator('pending', 'p1', 'pending'),
      other: coordinator('other', 'p2', 'ready'),
      plain: { ...coordinator('plain', 'p1', 'ready'), coordinatorMode: false },
    });

    updateProject('p1', { verifyCommand: undefined });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      IPC.MCP_CoordinatorRegistered,
      expect.objectContaining({ coordinatorTaskId: 'ready', projectId: 'p1', verifyCommand: '' }),
    );
  });

  it('leaves coordinators alone when the command is unchanged', () => {
    setStore('projects', [project('p1', 'npm test')]);
    setStore('tasks', { ready: coordinator('ready', 'p1', 'ready') });

    updateProject('p1', { verifyCommand: 'npm test', color: '#fff' });

    expect(invoke).not.toHaveBeenCalled();
  });

  it('tells the main process a renamed project’s new name, which agents use to start tasks there', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [project('p1', 'npm test')]);

    updateProject('p1', { name: 'Renamed' });

    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'projectPolicy',
      policy: expect.objectContaining({ projectId: 'p1', projectName: 'Renamed' }),
    });
  });

  it('tells the main process when a project stops being a Git repository', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [project('p1', 'npm test')]);

    updateProject('p1', { isGitRepo: false });

    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'projectPolicy',
      policy: expect.objectContaining({ projectId: 'p1', takesTasks: false }),
    });
  });
});

it('changes project peer permission only after backend acknowledgment', async () => {
  setStore('projects', [
    {
      id: 'consent',
      name: 'Consent',
      path: '/repo',
      color: '',
      allowPeerAccess: false,
      projectChat: { confirmTasks: false },
    },
  ]);
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Permission update failed'));
  await expect(updateProjectCoordination('consent', true)).rejects.toThrow(
    'Permission update failed',
  );
  expect(store.projects[0].allowPeerAccess).toBe(false);
  vi.mocked(invoke).mockResolvedValueOnce({});
  await updateProjectCoordination('consent', true);
  // The whole policy: a peer change must not undo the user turning confirming Project chat's tasks off.
  expect(invoke).toHaveBeenLastCalledWith(IPC.DelegationRequest, {
    action: 'projectPolicy',
    policy: {
      projectId: 'consent',
      projectName: 'Consent',
      allowPeerAccess: true,
      confirmTasks: false,
      takesTasks: true,
    },
  });
  expect(store.projects[0].allowPeerAccess).toBe(true);
});

it("confirms Project chat's tasks unless the user turned that off", () => {
  const project = { id: 'p', name: 'P', path: '/repo', color: '' };
  expect(delegationPolicy(project)).toMatchObject({ confirmTasks: true });
  expect(delegationPolicy({ ...project, projectChat: { closed: true } })).toMatchObject({
    confirmTasks: true,
  });
  expect(delegationPolicy({ ...project, projectChat: { confirmTasks: false } })).toMatchObject({
    confirmTasks: false,
  });
});

it("offers only projects with a Git worktree to give as targets for other projects' agents", () => {
  const project = { id: 'p', name: 'P', path: '/repo', color: '' };
  expect(delegationPolicy(project)).toMatchObject({ takesTasks: true });
  expect(delegationPolicy({ ...project, isGitRepo: false })).toMatchObject({ takesTasks: false });
  const notes = { ...project, kind: 'document' as const, documentPath: '/repo/notes.md' };
  expect(delegationPolicy(notes)).toMatchObject({ takesTasks: false });
});

it("tells the main process a new project's name, with peer access off", () => {
  vi.mocked(invoke).mockResolvedValue({});
  const id = addProject('Shop', '/work/shop-repo', true);
  expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'projectPolicy',
    policy: {
      projectId: id,
      projectName: 'Shop',
      allowPeerAccess: false,
      confirmTasks: true,
      takesTasks: true,
    },
  });
  // A folder without Git has no worktree to give a task started from another project.
  const plain = addProject('Notes', '/work/notes', false);
  expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'projectPolicy',
    policy: expect.objectContaining({ projectId: plain, takesTasks: false }),
  });
});

describe('quick edit projects', () => {
  afterEach(() => {
    setStore({ projects: [], tasks: {}, taskOrder: [], collapsedTaskOrder: [] });
    vi.clearAllMocks();
  });

  it('names a quick edit after its file and folder, and stops its sync on removal', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const id = addQuickEditProject(
      {
        projectRoot: '/data/quick-edits/abc',
        documentPath: 'spec.md',
        sourcePath: '/work/app/docs/spec.md',
      },
      false,
    );
    expect(store.projects.find((p) => p.id === id)).toMatchObject({
      name: 'spec.md · docs',
      quickEditSource: '/work/app/docs/spec.md',
    });

    const windows = addQuickEditProject(
      {
        projectRoot: 'C:\\data\\quick-edits\\def',
        documentPath: 'plan.md',
        sourcePath: 'C:\\work\\app\\notes\\plan.md',
      },
      false,
    );
    expect(store.projects.find((p) => p.id === windows)?.name).toBe('plan.md · notes');

    removeProject(id);
    expect(invoke).toHaveBeenCalledWith(IPC.StopQuickEdit, {
      projectRoot: '/data/quick-edits/abc',
    });
    expect(store.projects.some((p) => p.id === id)).toBe(false);
  });

  it('tells the main process a removed project is gone, so agents cannot start tasks there', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [{ id: 'gone', name: 'Gone', path: '/gone', color: '#000' }]);
    setStore('tasks', {});
    setStore('taskOrder', []);

    removeProject('gone');

    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'projectRemoved',
      projectId: 'gone',
    });
  });

  it('removes a project whose last task only waits for its exit animation', () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [{ id: 'gone', name: 'Gone', path: '/gone', color: '#000' }]);
    setStore('tasks', {
      t: { id: 't', projectId: 'gone', closingStatus: 'removing' } as Task,
      u: { id: 'u', projectId: 'kept' } as Task,
    });
    setStore('taskOrder', ['t', 'u']);

    removeProject('gone');
    expect(store.projects.some((p) => p.id === 'gone')).toBe(false);

    setStore('projects', [{ id: 'kept', name: 'Kept', path: '/kept', color: '#000' }]);
    removeProject('kept');
    expect(store.projects.some((p) => p.id === 'kept')).toBe(true);
    setStore(
      produce((st) => {
        st.tasks = {};
        st.taskOrder = [];
      }),
    );
  });

  it("keeps a removed project's ideas, no longer tied to it", () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    setStore('projects', [{ id: 'gone', name: 'Gone', path: '/gone', color: '#000' }]);
    setStore('taskIdeas', [{ id: 'i1', text: 'Dark mode', projectId: 'gone', createdAt: 1 }]);

    removeProject('gone');

    expect(store.taskIdeas).toEqual([
      { id: 'i1', text: 'Dark mode', projectId: null, createdAt: 1 },
    ]);
  });
});

describe('project order', () => {
  afterEach(() => {
    setStore({ projects: [] });
  });

  const names = () => store.projects.map((p) => p.name);

  it('keeps projects sorted by name, ignoring case, when added or renamed', () => {
    addProject('zeta', '/z');
    const beta = addProject('Beta', '/b');
    addProject('alpha', '/a');
    addProject('project10', '/p10');
    addProject('project9', '/p9');
    expect(names()).toEqual(['alpha', 'Beta', 'project9', 'project10', 'zeta']);

    updateProject(beta, { name: 'omega' });
    expect(names()).toEqual(['alpha', 'omega', 'project9', 'project10', 'zeta']);
  });
});
