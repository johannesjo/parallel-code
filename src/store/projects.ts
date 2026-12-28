import { sanitizeWorktreeIncludes, sanitizeWorktreeScript } from '../lib/worktree-includes';
import { sanitizeExtraFolders } from '../lib/extra-folders';
import { sanitizeRunCommands } from '../lib/run-commands';
import { produce } from 'solid-js/store';
import { openDialog } from '../lib/dialog';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import type { Project, Task } from './types';
import type { ProjectDelegationPolicy } from '../../electron/shared/delegation-types';
import { normalizeBranchPattern } from '../../electron/shared/branch-name';
import { sanitizeProjectIcon } from '../lib/project-icon';
import { projectHiddenAgentTaskIds } from '../documents/task-id';
import { closeProjectPages } from './project-pages';
import { folderName } from '../lib/path';
import { forgetGitHubLists } from './github-list-storage';
import { clearAgentActivity } from './taskStatus';
import { assignFreshSessionId } from './session-ids';
import { forgetAgentPrompts } from '../lib/prompt-history';
import { delegationRequest, registerTaskAuthority } from './delegation';
import { reattachLibrary } from './library-page';
import { findRelinkedTasks, reportRelinkedTasks } from './relink-tasks';

// Pastels, plus one deeper blue so two blue projects stay distinguishable.
export const PROJECT_COLORS = [
  { name: 'Red', color: 'hsl(0, 70%, 75%)' },
  { name: 'Orange', color: 'hsl(30, 70%, 75%)' },
  { name: 'Yellow', color: 'hsl(60, 70%, 75%)' },
  { name: 'Green', color: 'hsl(120, 70%, 75%)' },
  { name: 'Turquoise', color: 'hsl(180, 70%, 75%)' },
  { name: 'Light blue', color: 'hsl(210, 70%, 75%)' },
  { name: 'Blue', color: 'hsl(220, 70%, 62%)' },
  { name: 'Purple', color: 'hsl(260, 70%, 75%)' },
  { name: 'Magenta', color: 'hsl(300, 70%, 75%)' },
  { name: 'Pink', color: 'hsl(330, 70%, 75%)' },
];

export function randomPastelColor(): string {
  return PROJECT_COLORS[Math.floor(Math.random() * PROJECT_COLORS.length)].color;
}

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Projects are listed alphabetically everywhere; the store array is that order. */
export function sortProjects(projects: Project[]): void {
  projects.sort((a, b) => byName.compare(a.name, b.name));
}

export function getProject(projectId: string): Project | undefined {
  return store.projects.find((p) => p.id === projectId);
}

/** Whether merging a task closes it, as opposed to leaving it open for the user to close. */
export function closesTaskOnMerge(projectId: string): boolean {
  return getProject(projectId)?.closeTaskOnMerge ?? true;
}

/**
 * Whether a local merge deletes the task's worktree and branch, which closes the task.
 * Both settings must allow it: the merge's cleanup always deletes the branch, so where
 * branches are kept, a local merge leaves the task open even with closeTaskOnMerge on.
 */
export function cleansUpOnMerge(projectId: string): boolean {
  return closesTaskOnMerge(projectId) && (getProject(projectId)?.deleteBranchOnClose ?? true);
}

export function addProject(name: string, path: string, isGitRepo?: boolean): string {
  const id = crypto.randomUUID();
  const color = randomPastelColor();
  const project: Project = { id, name, path, color, isGitRepo };
  setStore(
    produce((s) => {
      s.projects.push(project);
      sortProjects(s.projects);
      s.lastProjectId = id;
    }),
  );
  // Agents and cross-project read confirmations show this name instead of the folder name.
  void delegationRequest({
    action: 'projectPolicy',
    policy: delegationPolicy(project),
  }).catch((error: unknown) => console.warn('Could not send the new project name:', error));
  // A Library kept when an earlier copy of this project was removed comes back.
  reattachLibrary(id, path);
  return id;
}

/** A quick edit: a document project on the private copy of a file that lives elsewhere. */
export function addQuickEditProject(
  target: { projectRoot: string; documentPath: string; sourcePath: string },
  transient: boolean,
): string {
  return pushDocumentProject({
    ...(transient ? { quickEditTransient: true } : {}),
    // `spec.md · docs`: quick edits of same-named files stay apart under Documents.
    name: `${target.documentPath} · ${target.sourcePath.split(/[\\/]/).slice(-2, -1)[0] || '/'}`,
    path: target.projectRoot,
    documentPath: target.documentPath,
    quickEditSource: target.sourcePath,
  });
}

function pushDocumentProject(
  fields: Pick<
    Project,
    'name' | 'path' | 'documentPath' | 'quickEditSource' | 'quickEditTransient'
  >,
): string {
  const id = crypto.randomUUID();
  const project: Project = {
    id,
    color: randomPastelColor(),
    isGitRepo: true,
    kind: 'document',
    ...fields,
  };
  // Not the default for new tasks: a document project has no task flow.
  setStore(
    produce((s) => {
      s.projects.push(project);
      sortProjects(s.projects);
    }),
  );
  return id;
}

export function isDocumentProject(project: Project | undefined): boolean {
  return project?.kind === 'document' && typeof project.documentPath === 'string';
}

/** A transient quick edit now holds work: list it under Documents and stop cleaning it up. */
export function keepQuickEdit(projectId: string): void {
  setStore(
    produce((s) => {
      const project = s.projects.find((p) => p.id === projectId);
      if (project) delete project.quickEditTransient;
    }),
  );
}

/** Records an open of a document, which orders the Documents list. */
export function markDocumentOpened(projectId: string): void {
  setStore('projects', (p) => p.id === projectId, 'quickEditOpenedAt', Date.now());
}

/**
 * Projects that take tasks, and the only ones listed under Projects. Documents,
 * including ones from document projects of older versions, are listed under Documents.
 */
export function codeProjects(): Project[] {
  return store.projects.filter((project) => !isDocumentProject(project));
}

export function setProjectFavorite(projectId: string, favorite: boolean): void {
  setStore('projects', (p) => p.id === projectId, 'favorite', favorite || undefined);
}

export function removeProject(projectId: string): void {
  // Guard: skip removal if any tasks still reference this project. One marked
  // removing has closed and only waits for its exit animation to leave the store.
  const allTaskIds = [...store.taskOrder, ...store.collapsedTaskOrder];
  const hasLinkedTasks = allTaskIds.some((tid) => {
    const task = store.tasks[tid];
    return task?.projectId === projectId && task.closingStatus !== 'removing';
  });
  if (hasLinkedTasks) {
    console.warn(
      'removeProject: skipped — tasks still reference this project. Use removeProjectWithTasks.',
    );
    return;
  }

  const quickEditRoot = store.projects.find((p) => p.id === projectId && p.quickEditSource)?.path;
  // A removed quick edit stops writing to its original; its copy stays for a later reopen.
  if (quickEditRoot)
    invoke(IPC.StopQuickEdit, { projectRoot: quickEditRoot }).catch((err: unknown) =>
      console.error('Failed to stop quick edit sync:', err),
    );
  setStore(
    produce((s) => {
      s.projects = s.projects.filter((p) => p.id !== projectId);
      if (s.lastProjectId === projectId) {
        s.lastProjectId = s.projects[0]?.id ?? null;
      }
      delete s.missingProjectIds[projectId];
      // A stale id would keep task shortcuts disabled with no page shown.
      if (s.githubIssuesProjectId === projectId) s.githubIssuesProjectId = null;
      if (s.libraryProjectId === projectId) s.libraryProjectId = null;
      if (s.kanbanProjectId === projectId) s.kanbanProjectId = null;
      // An idea outlives its project: it stays, belonging to none.
      for (const idea of s.taskIdeas) if (idea.projectId === projectId) idea.projectId = null;
    }),
  );
  forgetGitHubLists(projectId);
  // The main process would otherwise keep a removed project's secrets until restart.
  void syncProjectAgentEnv(projectId, undefined);
  void syncProjectWorktreeSettings(projectId, undefined);
  void delegationRequest({ action: 'projectRemoved', projectId }).catch((error: unknown) =>
    console.warn('Could not forget the removed project:', error),
  );
}

export function updateProject(
  projectId: string,
  updates: Partial<
    Pick<
      Project,
      | 'allowPeerAccess'
      | 'name'
      | 'color'
      | 'icon'
      | 'branchPrefix'
      | 'deleteBranchOnClose'
      | 'closeTaskOnMerge'
      | 'defaultGitIsolation'
      | 'defaultBaseBranch'
      | 'startFromLocalBase'
      | 'coverageReportPath'
      | 'verifyCommand'
      | 'agentEnv'
      | 'evidenceChecks'
      | 'verifyAutoRun'
      | 'reviewChecks'
      | 'terminalBookmarks'
      | 'runCommands'
      | 'worktreeSetupScript'
      | 'worktreeTeardownScript'
      | 'worktreeSuspendScript'
      | 'worktreeResumeScript'
      | 'worktreeIncludes'
      | 'extraFolders'
      | 'isGitRepo'
      | 'documentMainAgentId'
      | 'documentSessions'
      | 'documentModels'
      | 'documentTerminalAgentId'
      | 'documentTaskId'
      | 'documentPath'
      | 'documentOpenPath'
      | 'documentRecentPaths'
      | 'documentZoom'
      | 'documentPanelCollapsed'
      | 'documentPanelTab'
    >
  >,
): void {
  const previousVerifyCommand = getProject(projectId)?.verifyCommand;
  setStore(
    produce((s) => {
      const idx = s.projects.findIndex((p) => p.id === projectId);
      if (idx === -1) return;
      if (updates.allowPeerAccess !== undefined)
        s.projects[idx].allowPeerAccess = updates.allowPeerAccess;
      if (updates.name !== undefined) s.projects[idx].name = updates.name;
      if (updates.color !== undefined) s.projects[idx].color = updates.color;
      if (Object.prototype.hasOwnProperty.call(updates, 'icon'))
        s.projects[idx].icon = sanitizeProjectIcon(updates.icon);
      if (updates.branchPrefix !== undefined)
        s.projects[idx].branchPrefix = normalizeBranchPattern(updates.branchPrefix);
      if (updates.deleteBranchOnClose !== undefined)
        s.projects[idx].deleteBranchOnClose = updates.deleteBranchOnClose;
      if (updates.closeTaskOnMerge !== undefined)
        s.projects[idx].closeTaskOnMerge = updates.closeTaskOnMerge;
      if (updates.defaultGitIsolation !== undefined)
        s.projects[idx].defaultGitIsolation = updates.defaultGitIsolation;
      if (Object.prototype.hasOwnProperty.call(updates, 'defaultBaseBranch'))
        s.projects[idx].defaultBaseBranch = updates.defaultBaseBranch;
      if (updates.startFromLocalBase !== undefined)
        s.projects[idx].startFromLocalBase = updates.startFromLocalBase || undefined;
      if (Object.prototype.hasOwnProperty.call(updates, 'coverageReportPath'))
        s.projects[idx].coverageReportPath = updates.coverageReportPath;
      if (Object.prototype.hasOwnProperty.call(updates, 'verifyCommand'))
        s.projects[idx].verifyCommand = updates.verifyCommand;
      if (Object.prototype.hasOwnProperty.call(updates, 'agentEnv'))
        s.projects[idx].agentEnv = updates.agentEnv;
      if (Object.prototype.hasOwnProperty.call(updates, 'evidenceChecks'))
        s.projects[idx].evidenceChecks = updates.evidenceChecks;
      // Stored only when off, matching how persistence normalizes it.
      if (updates.verifyAutoRun !== undefined)
        s.projects[idx].verifyAutoRun = updates.verifyAutoRun ? undefined : false;
      if (updates.reviewChecks !== undefined)
        s.projects[idx].reviewChecks = [...updates.reviewChecks];
      if (updates.terminalBookmarks !== undefined)
        s.projects[idx].terminalBookmarks = updates.terminalBookmarks;
      if (Object.prototype.hasOwnProperty.call(updates, 'runCommands'))
        s.projects[idx].runCommands = sanitizeRunCommands(updates.runCommands);
      if (Object.prototype.hasOwnProperty.call(updates, 'worktreeSetupScript'))
        s.projects[idx].worktreeSetupScript = sanitizeWorktreeScript(updates.worktreeSetupScript);
      if (Object.prototype.hasOwnProperty.call(updates, 'worktreeTeardownScript'))
        s.projects[idx].worktreeTeardownScript = sanitizeWorktreeScript(
          updates.worktreeTeardownScript,
        );
      if (Object.prototype.hasOwnProperty.call(updates, 'worktreeSuspendScript'))
        s.projects[idx].worktreeSuspendScript = sanitizeWorktreeScript(
          updates.worktreeSuspendScript,
        );
      if (Object.prototype.hasOwnProperty.call(updates, 'worktreeResumeScript'))
        s.projects[idx].worktreeResumeScript = sanitizeWorktreeScript(updates.worktreeResumeScript);
      if (Object.prototype.hasOwnProperty.call(updates, 'worktreeIncludes'))
        s.projects[idx].worktreeIncludes = sanitizeWorktreeIncludes(updates.worktreeIncludes);
      if (Object.prototype.hasOwnProperty.call(updates, 'extraFolders'))
        s.projects[idx].extraFolders = sanitizeExtraFolders(updates.extraFolders);
      if (updates.isGitRepo !== undefined) s.projects[idx].isGitRepo = updates.isGitRepo;
      if (updates.documentMainAgentId !== undefined)
        s.projects[idx].documentMainAgentId = updates.documentMainAgentId;
      if (updates.documentSessions !== undefined)
        s.projects[idx].documentSessions = updates.documentSessions;
      if (updates.documentModels !== undefined)
        s.projects[idx].documentModels = updates.documentModels;
      if (updates.documentTerminalAgentId !== undefined)
        s.projects[idx].documentTerminalAgentId = updates.documentTerminalAgentId;
      if (Object.prototype.hasOwnProperty.call(updates, 'documentTaskId'))
        s.projects[idx].documentTaskId = updates.documentTaskId;
      if (updates.documentPath !== undefined) s.projects[idx].documentPath = updates.documentPath;
      if (updates.documentOpenPath !== undefined)
        s.projects[idx].documentOpenPath = updates.documentOpenPath;
      if (updates.documentRecentPaths !== undefined)
        s.projects[idx].documentRecentPaths = updates.documentRecentPaths;
      if (updates.documentPanelCollapsed !== undefined)
        s.projects[idx].documentPanelCollapsed = updates.documentPanelCollapsed;
      if (updates.documentPanelTab !== undefined)
        s.projects[idx].documentPanelTab = updates.documentPanelTab;
      if (updates.documentZoom !== undefined) s.projects[idx].documentZoom = updates.documentZoom;
      if (updates.name !== undefined) sortProjects(s.projects);
    }),
  );
  if (
    Object.prototype.hasOwnProperty.call(updates, 'verifyCommand') &&
    updates.verifyCommand !== previousVerifyCommand
  ) {
    syncCoordinatorVerifyCommand(projectId, updates.verifyCommand);
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'agentEnv')) {
    void syncProjectAgentEnv(projectId, updates.agentEnv);
  }
  if (
    Object.prototype.hasOwnProperty.call(updates, 'worktreeTeardownScript') ||
    Object.prototype.hasOwnProperty.call(updates, 'worktreeIncludes') ||
    Object.prototype.hasOwnProperty.call(updates, 'branchPrefix')
  ) {
    void syncProjectWorktreeSettings(projectId, getProject(projectId));
  }
  // Agents elsewhere name this project, and only a Git one, to start tasks there.
  const changed =
    updates.name !== undefined || updates.isGitRepo !== undefined
      ? getProject(projectId)
      : undefined;
  if (changed)
    void delegationRequest({ action: 'projectPolicy', policy: delegationPolicy(changed) }).catch(
      (error: unknown) => console.warn('Could not send the changed project policy:', error),
    );
}

/** Hands the project's agent env vars to the main process, which applies them
 *  at spawn. Never rejects; the warning leaves the values out. */
export async function syncProjectAgentEnv(
  projectId: string,
  env: Record<string, string> | undefined,
): Promise<void> {
  try {
    await invoke(IPC.SetProjectAgentEnv, { projectId, env: env ?? {} });
  } catch (error) {
    console.warn('Could not apply project environment variables:', String(error));
  }
}

/** Hands the project's teardown script, saved worktree includes, memory
 *  setting and branch pattern to the main process, which creates and closes coordinator sub-tasks
 *  without asking the renderer. A missing project clears them. Never rejects. */
export async function syncProjectWorktreeSettings(
  projectId: string,
  project:
    | Pick<
        Project,
        'worktreeTeardownScript' | 'worktreeIncludes' | 'memoryInPrompts' | 'branchPrefix'
      >
    | undefined,
): Promise<void> {
  try {
    await invoke(IPC.SetProjectWorktreeSettings, {
      projectId,
      teardownScript: project?.worktreeTeardownScript,
      includes: project?.worktreeIncludes,
      ...(project?.memoryInPrompts === false && { memoryInPrompts: false }),
      ...(project?.branchPrefix && { branchPrefix: project.branchPrefix }),
    });
  } catch (error) {
    console.warn('Could not apply project worktree settings:', String(error));
  }
}

/** Coordinators cache the verify command in the main process when they
 *  register, so a change here has to be pushed to the ones already running. */
function syncCoordinatorVerifyCommand(projectId: string, verifyCommand: string | undefined): void {
  for (const task of Object.values(store.tasks)) {
    if (task.projectId !== projectId) continue;
    if (!task.coordinatorMode) {
      if (task.delegationParent) {
        const agent = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : task.savedAgentDef;
        void registerTaskAuthority(task, agent).catch((error: unknown) =>
          console.warn('Could not update delegation verification:', error),
        );
      }
      continue;
    }
    if (task.mcpStartupStatus !== 'ready') continue;
    invoke(IPC.MCP_CoordinatorRegistered, {
      coordinatorTaskId: task.id,
      projectId,
      coordinatorBranch: task.branchName || undefined,
      worktreePath: task.worktreePath,
      // An empty string clears the command; JSON serialization drops undefined keys.
      verifyCommand: verifyCommand ?? '',
    }).catch((err) => {
      console.warn('[MCP] Failed to update coordinator verify command:', err);
    });
  }
}

export function getProjectBranchPrefix(projectId: string): string {
  const raw = store.projects.find((p) => p.id === projectId)?.branchPrefix ?? 'task';
  return normalizeBranchPattern(raw);
}

export function getProjectPath(projectId: string): string | undefined {
  return store.projects.find((p) => p.id === projectId)?.path;
}

/** The branch new tasks start from: the project setting, else the repository's main branch. */
export async function getProjectBaseBranch(project: Project): Promise<string> {
  return (
    project.defaultBaseBranch ??
    (await invoke<string>(IPC.GetMainBranch, { projectRoot: project.path }))
  );
}

export function projectIsGitRepo(projectId: string): boolean {
  return getProject(projectId)?.isGitRepo !== false;
}

let picking = false;

/** Asks for a folder and links it; null when cancelled, or while the dialog is already open. */
export async function pickAndAddProject(): Promise<string | null> {
  // A button, Ctrl+N and a dropped link can all ask at once; one dialog answers them.
  if (picking) return null;
  picking = true;
  try {
    const selected = await openDialog({ directory: true, multiple: false });
    if (!selected) return null;
    const path = selected as string;

    const isGitRepo = await invoke<boolean>(IPC.CheckIsGitRepo, { path });

    return addProject(folderName(path), path, isGitRepo);
  } finally {
    picking = false;
  }
}

/** Check each project path and record which ones are missing. */
export async function validateProjectPaths(): Promise<void> {
  const missing: Record<string, true> = {};
  for (const project of store.projects) {
    try {
      const exists = await invoke<boolean>(IPC.CheckPathExists, { path: project.path });
      if (!exists) missing[project.id] = true;
    } catch {
      missing[project.id] = true;
    }
  }
  setStore('missingProjectIds', missing);
}

/** Let the user pick a new folder for a project whose path is missing. */
export async function relinkProject(projectId: string): Promise<boolean> {
  const selected = await openDialog({ directory: true, multiple: false });
  if (!selected) return false;
  const newPath = selected as string;

  const isGitRepo = await invoke<boolean>(IPC.CheckIsGitRepo, { path: newPath });

  const exists = await invoke<boolean>(IPC.CheckPathExists, { path: newPath });
  if (!exists) return false;
  const project = getProject(projectId);
  if (!project) return false;
  const moved = projectHiddenAgentTaskIds(project)
    .map((id) => store.tasks[id])
    .filter((task): task is Task => !!task && task.worktreePath !== newPath);
  // The board reads its file from the project path it opened with.
  if (store.kanbanProjectId === projectId && project.path !== newPath) {
    setStore('kanbanProjectId', null);
  }
  if (moved.length) {
    // Unmount before stopping old PTYs; an attached process cannot change cwd.
    if (store.activeDocumentProjectId === projectId) setStore('activeDocumentProjectId', null);
    if (
      store.githubIssuesProjectId === projectId ||
      store.libraryProjectId === projectId ||
      store.kanbanProjectId === projectId
    ) {
      closeProjectPages();
    }
    await Promise.all(
      moved.flatMap((task) =>
        [...task.agentIds, ...task.shellAgentIds].map((agentId) =>
          invoke(IPC.KillAgent, { agentId }),
        ),
      ),
    );
    for (const task of moved) for (const id of task.agentIds) clearAgentActivity(id);
  }
  const relinkedTasks = await findRelinkedTasks(project, newPath);

  setStore(
    produce((s) => {
      const idx = s.projects.findIndex((p) => p.id === projectId);
      if (idx === -1) return;
      for (const { task, place } of relinkedTasks.moved) {
        // One closed during the lookup is gone.
        if (s.tasks[task.id]) s.tasks[task.id].worktreePath = place;
      }
      s.projects[idx].path = newPath;
      s.projects[idx].isGitRepo = isGitRepo;
      for (const task of moved) {
        s.tasks[task.id].worktreePath = newPath;
        for (const id of task.agentIds) {
          const agent = s.agents[id];
          if (!agent) continue;
          // A fresh conversation needs a fresh id: `resumed = false` below means
          // the relaunch passes `--session-id`, which Claude rejects for a
          // session that already exists, so reusing this pane's old id would
          // stop it launching at all after the project moves.
          assignFreshSessionId(s, task.id, id, agent.def.command);
          forgetAgentPrompts(s.tasks[task.id], id);
          agent.resumed = false;
          agent.attachExisting = false;
          agent.status = 'running';
          agent.exitCode = null;
          agent.signal = null;
          agent.lastOutput = [];
          agent.generation++;
        }
      }
    }),
  );
  reportRelinkedTasks(relinkedTasks);
  const relinked = getProject(projectId);
  // Agents elsewhere can start tasks here only while it is a Git repository.
  if (relinked)
    void delegationRequest({ action: 'projectPolicy', policy: delegationPolicy(relinked) }).catch(
      (error: unknown) => console.warn('Could not send the relinked project policy:', error),
    );

  if (exists) {
    // A returned copy would be merged into the old object, keeping the key.
    setStore(
      'missingProjectIds',
      produce((missing) => {
        delete missing[projectId];
      }),
    );
  }
  return exists;
}

export function isProjectMissing(projectId: string): boolean {
  return projectId in store.missingProjectIds;
}

/** Whether a project can have a plan: a code project still on disk. */
export function isPlannableProject(projectId: string | null): boolean {
  const project = store.projects.find((p) => p.id === projectId);
  return !!project && !isDocumentProject(project) && !isProjectMissing(project.id);
}

/** The one project that can have a plan; null while there are several to choose from. */
export function onlyPlannableProjectId(): string | null {
  const plannable = store.projects.filter((p) => isPlannableProject(p.id));
  return plannable.length === 1 ? plannable[0].id : null;
}

/**
 * What the main process enforces for a project's agents. A push replaces the
 * whole policy there, so every push sends all of it.
 */
export function delegationPolicy(project: Project): ProjectDelegationPolicy {
  return {
    projectId: project.id,
    projectName: project.name,
    allowPeerAccess: project.allowPeerAccess === true,
    confirmTasks: project.projectChat?.confirmTasks !== false,
    takesTasks: !isDocumentProject(project) && project.isGitRepo !== false,
  };
}

/** Peer permission changes take effect in the main process before the UI reports success. */
export async function updateProjectCoordination(
  projectId: string,
  allowPeerAccess: boolean,
): Promise<void> {
  const project = store.projects.find((p) => p.id === projectId);
  await delegationRequest({
    action: 'projectPolicy',
    policy: project
      ? { ...delegationPolicy(project), allowPeerAccess }
      : { projectId, projectName: projectId, allowPeerAccess },
  });
  updateProject(projectId, { allowPeerAccess });
}
