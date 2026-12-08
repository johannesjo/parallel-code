/** Task actions that reach claude.ai: Remote Control for the running agent, and a cloud handoff. */

import { IPC } from '../../electron/ipc/channels';
import type { RemoteCloudHandoff } from '../../electron/remote/protocol';
import { UNSEEN_FILES_ERROR } from '../../electron/shared/commit-errors';
import type { ChangedFile, CommitInfo } from '../ipc/types';
import {
  buildCloudHandoffPrompt,
  CLOUD_HANDOFF_COMMIT_MESSAGE,
  type CloudHandoffInput,
  cloudLaunchArgs,
  isClaudeCommand,
  remoteControlCommand,
} from '../lib/claude-cloud';
import { Channel, invoke } from '../lib/ipc';
import { getTaskDiffBaseBranch } from '../lib/load-task-diff';
import { claudeSessionUrl } from '../lib/claude-session-url';
import { errMessage, warn as logWarn } from '../lib/log';
import { watchCloudTerminal } from './cloud-session-links';
import { isAgentChat } from './agent-chat';
import { openTeleportTask } from './navigation';
import { setStore, store } from './core';
import { pushTask, spawnProgramForTask, typeIntoAgent } from './tasks';
import { isAgentAskingQuestion } from './taskStatus';
import type { Agent, Task } from './types';

/**
 * The task's lead agent when it is a running Claude terminal, the only kind
 * `/remote-control` can be typed into. The chat view drives the CLI without
 * its TUI, which Remote Control does not document support for.
 */
export function remoteControlAgent(task: Task): Agent | null {
  const agentId = task.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  // A Docker agent's claude.ai sign-in is not verified to reach Remote Control.
  if (task.dockerMode || task.closingStatus) return null;
  if (!agent || agent.status !== 'running' || !isClaudeCommand(agent.def.command)) return null;
  return isAgentChat(task, agent.id) ? null : agent;
}

/**
 * Why typing `/remote-control` into the agent now would go wrong, or null. It would
 * join a draft in the prompt, and on a question or permission dialog its Enter
 * would pick the highlighted option.
 */
export function remoteControlBlocker(task: Task, agent: Agent): string | null {
  if (task.terminalInputPending) return 'Send or clear the text typed in the agent terminal first.';
  if (isAgentAskingQuestion(agent.id)) return 'Answer the question in the agent terminal first.';
  return null;
}

/** Whether Remote Control was turned on in this agent's current session. */
export function remoteControlStarted(agent: Agent): boolean {
  return agent.remoteControlGeneration === agent.generation;
}

/**
 * Turns on Remote Control, named after the task; once on, opens the CLI's
 * status panel instead, where the session URL and Disconnect live.
 */
export async function runRemoteControl(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  const agent = task ? remoteControlAgent(task) : null;
  if (!task || !agent || remoteControlBlocker(task, agent)) return;
  const started = remoteControlStarted(agent);
  const generation = agent.generation;
  // Not sendPrompt: a slash command starts no turn, so it must not mark the agent
  // busy or enter the prompt history.
  await typeIntoAgent(taskId, agent.id, remoteControlCommand(task.name, !started));
  // shortcut: recorded once sent, even if the user declines the CLI's confirmation;
  // a later click then sends a bare `/remote-control`, which asks again unnamed.
  // A restart while sending spawns a session that never saw the command.
  if (store.agents[agent.id]?.generation === generation)
    setStore('agents', agent.id, 'remoteControlGeneration', generation);
}

/**
 * The Claude command a cloud handoff runs, from the task's own lead agent so a
 * custom install path carries over. A Docker task's terminals run inside its
 * container, which has no claude.ai sign-in for `--cloud`.
 */
export function cloudHandoffCommand(task: Task): string | null {
  return cloudHandoffAgent(task)?.def.command ?? null;
}

function cloudHandoffAgent(task: Task): Agent | null {
  if (task.dockerMode || task.closingStatus) return null;
  const agentId = task.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  return agent && isClaudeCommand(agent.def.command) ? agent : null;
}

/**
 * Starts a cloud session from the task's worktree in a new task terminal, where its setup
 * checklist shows. The session link it prints is kept on the task (see cloud-session-links).
 * shortcut: only the shell count persists, so after an app restart the terminal comes back
 * as a plain shell — persist launches with shells if that surprises users.
 */
export function startCloudSession(taskId: string, prompt: string): void {
  const task = store.tasks[taskId];
  const agent = task ? cloudHandoffAgent(task) : null;
  if (!agent) return;
  const terminalId = spawnProgramForTask(taskId, {
    command: agent.def.command,
    args: cloudLaunchArgs(prompt),
    envFile: store.agentEnvFiles[agent.def.id],
  });
  watchCloudTerminal(terminalId, taskId);
}

/** The task's last cloud session, when one was recorded. */
export function bringBackCloudSessionId(task: Task): string | null {
  return task.cloudSessionId ?? null;
}

/**
 * Continues the task's cloud session on this computer, in a new task of the same
 * project: the new-task form's teleport flow gives it a worktree of its own, so the
 * session's branch is never checked out under the task's agent while it works.
 */
export function bringBackCloudSession(taskId: string): void {
  const task = store.tasks[taskId];
  const sessionId = task ? bringBackCloudSessionId(task) : null;
  if (task && sessionId) openTeleportTask(sessionId, task.projectId);
}

/** What a handoff prompt can say about the task without asking git. */
function taskHandoffInput(task: Task): CloudHandoffInput {
  const history = (task.promptHistory ?? []).map((entry) => entry.text);
  const goal = task.savedInitialPrompt ?? task.initialPrompt ?? history[0];
  return {
    taskName: task.name,
    goal,
    recentPrompts: history.length ? history : task.lastPrompt ? [task.lastPrompt] : [],
    baseBranch: task.baseBranch,
  };
}

/** The handoff prompt from the task alone, shown until the git facts are read. */
export function cloudHandoffPromptFor(task: Task): string {
  return buildCloudHandoffPrompt(taskHandoffInput(task));
}

/** What a handoff knows about the task and its branch. */
export interface CloudHandoffFacts {
  input: CloudHandoffInput;
  /** Changes not committed in the worktree, which a cloud clone from GitHub lacks. */
  uncommitted: UncommittedSummary;
  /** Every uncommitted file shown: a handoff's commit adds no new file beyond them. */
  shownPaths: string[];
}

/** Uncommitted changes, with a few paths to name in the dialog. */
export interface UncommittedSummary {
  count: number;
  /** New files, untracked or staged: a commit would add them, and a push publish them. */
  untracked: number;
  paths: string[];
}

function summarizeUncommitted(files: readonly ChangedFile[]): UncommittedSummary {
  return {
    count: files.length,
    untracked: files.filter((f) => f.status === '?' || f.status === 'A').length,
    paths: files.slice(0, NAMED_UNCOMMITTED_PATHS).map((f) => f.path),
  };
}

function readUncommitted(task: Task): Promise<ChangedFile[]> {
  return invoke<ChangedFile[]>(IPC.GetUncommittedChangedFiles, {
    worktreePath: task.worktreePath,
  }).then((files) => asArray<ChangedFile>(files));
}

const NAMED_UNCOMMITTED_PATHS = 5;

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Reads the branch's commits, its changed files and the uncommitted changes. Each fact
 * that cannot be read is left out, so a git failure never blocks the handoff.
 */
export async function loadCloudHandoffFacts(task: Task): Promise<CloudHandoffFacts> {
  const baseBranch = getTaskDiffBaseBranch(task.gitIsolation, task.baseBranch);
  const quiet = (what: string) => (err: unknown) => {
    logWarn('claude-cloud', `Reading ${what} for the cloud handoff failed`, { err: String(err) });
    return [];
  };
  const [commits, files, uncommitted] = await Promise.all([
    task.gitIsolation === 'worktree'
      ? invoke<CommitInfo[]>(IPC.GetBranchCommits, {
          worktreePath: task.worktreePath,
          baseBranch,
        }).catch(quiet('branch commits'))
      : [],
    invoke<ChangedFile[]>(IPC.GetChangedFiles, {
      worktreePath: task.worktreePath,
      baseBranch,
    }).catch(quiet('changed files')),
    readUncommitted(task).catch(quiet('uncommitted files')),
  ]);
  return {
    input: {
      ...taskHandoffInput(task),
      commitSubjects: asArray<CommitInfo>(commits).map((c) => c.message),
      files: asArray<ChangedFile>(files).map((f) => ({
        path: f.path,
        added: f.lines_added,
        removed: f.lines_removed,
      })),
    },
    uncommitted: summarizeUncommitted(uncommitted),
    shownPaths: uncommitted.map((f) => f.path),
  };
}

/**
 * Whether the handoff commits the uncommitted changes unless the user says otherwise:
 * not when that would add new files, which the push would then publish unasked.
 */
export function commitsByDefault(changes: UncommittedSummary): boolean {
  return changes.untracked === 0;
}

/**
 * The handoff prompt from the facts. `leftBehind` says the uncommitted changes will not
 * reach the cloud, so the prompt warns that the branch may be incomplete.
 */
export function cloudHandoffPrompt(facts: CloudHandoffFacts, leftBehind: boolean): string {
  return buildCloudHandoffPrompt({
    ...facts.input,
    uncommitted: leftBehind && facts.uncommitted.count > 0,
  });
}

/** Files that appeared since a handoff was shown: committing them would publish them unseen. */
export class NewFilesSinceShownError extends Error {}

/** Statuses of a file the commit adds: untracked, staged as new, or renamed or copied to a new path. */
const NEW_FILE_STATUSES = new Set(['?', 'A', 'R', 'C']);

/**
 * Commits every change in the worktree, untracked files included, so the cloud clone
 * gets them once pushed. Reads the worktree again first: the agent may have committed
 * since the dialog opened, and committing nothing would fail. Refuses when a new file,
 * untracked or staged, appeared beyond `shownPaths`, the files the user saw, since the
 * push would publish it unseen. The repository's own commit hooks run, and may refuse it.
 * Resolves whether a commit was made.
 */
export async function commitForCloudHandoff(
  task: Task,
  shownPaths: readonly string[],
): Promise<boolean> {
  const failed = (err: unknown) =>
    new Error(
      `${errMessage(err)}. Commit the changes yourself, or untick the commit to leave them behind.`,
    );
  const current = await readUncommitted(task).catch((err: unknown) => {
    throw failed(err);
  });
  if (current.length === 0) return false;
  const shown = new Set(shownPaths);
  const appeared = current
    .filter((f) => NEW_FILE_STATUSES.has(f.status) && !shown.has(f.path))
    .map((f) => f.path);
  if (appeared.length > 0) {
    const named = appeared.slice(0, NAMED_UNCOMMITTED_PATHS).join(', ');
    const more = appeared.length > NAMED_UNCOMMITTED_PATHS ? ', …' : '';
    throw new NewFilesSinceShownError(
      `${appeared.length === 1 ? `New file ${named}` : `${appeared.length} new files (${named}${more})`} appeared since this opened. Look them over before a push publishes them.`,
    );
  }
  try {
    await invoke(IPC.CommitAll, {
      worktreePath: task.worktreePath,
      message: CLOUD_HANDOFF_COMMIT_MESSAGE,
      // Checked again as it stages: a file can appear after this read, or a
      // read that failed can have listed none.
      shownPaths: [...shownPaths],
    });
    return true;
  } catch (err) {
    const message = errMessage(err);
    const at = message.indexOf(UNSEEN_FILES_ERROR);
    if (at >= 0)
      throw new NewFilesSinceShownError(
        `${message.slice(at)}. Look them over before a push publishes them.`,
      );
    throw failed(err);
  }
}

/** Whether a phone may hand the task to the cloud, with what its dialog shows. */
export async function cloudHandoffForMobile(taskId: string): Promise<RemoteCloudHandoff> {
  const task = store.tasks[taskId];
  if (!task) return { available: false, reason: 'Task not found.' };
  if (!cloudHandoffAgent(task))
    return {
      available: false,
      reason: 'Only Claude Code tasks outside Docker can continue in the cloud.',
    };
  const facts = await loadCloudHandoffFacts(task);
  shownToPhone.set(taskId, facts.shownPaths);
  const canPush = task.gitIsolation === 'worktree';
  const sessionId = bringBackCloudSessionId(task);
  const prompts = {
    committing: cloudHandoffPrompt(facts, false),
    leavingBehind: cloudHandoffPrompt(facts, true),
  };
  return {
    available: true,
    prompt:
      commitsByDefault(facts.uncommitted) && canPush ? prompts.committing : prompts.leavingBehind,
    prompts,
    branchName: task.branchName,
    canPush,
    uncommitted: facts.uncommitted,
    ...(sessionId && { sessionUrl: claudeSessionUrl(sessionId) }),
  };
}

/** The files each task's phone handoff last showed: its commit adds no new file beyond them. */
const shownToPhone = new Map<string, string[]>();

/** Tasks whose phone handoff is under way, so a retry after a slow push starts no second session. */
const handoffsInFlight = new Set<string>();

/**
 * A phone's cloud handoff, as the desktop dialog runs it: commit the uncommitted changes and
 * push first when asked, since the cloud clones from GitHub, then start the session. A failed
 * commit or push starts nothing.
 */
export async function startCloudHandoffFromMobile(
  taskId: string,
  options: { prompt: string; push: boolean; commit?: boolean },
): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || !cloudHandoffAgent(task)) throw new Error('This task cannot continue in the cloud');
  if (handoffsInFlight.has(taskId)) throw new Error('A cloud session is already starting');
  handoffsInFlight.add(taskId);
  try {
    if (options.push && task.gitIsolation === 'worktree') {
      if (options.commit) await commitForCloudHandoff(task, shownToPhone.get(taskId) ?? []);
      // Nobody reads the push output on the phone; the error message carries a failure.
      const channel = new Channel<string>();
      try {
        await pushTask(taskId, channel);
      } finally {
        channel.dispose();
      }
    }
    // Closed or turned into a Docker task while the push ran.
    const current = store.tasks[taskId];
    if (!current || !cloudHandoffAgent(current))
      throw new Error('The task changed during the push');
    startCloudSession(taskId, options.prompt);
  } finally {
    handoffsInFlight.delete(taskId);
  }
}
