/**
 * A document has no agent of its own: it borrows the terminal of the task it
 * belongs to ("the document's task"), and what it sends goes to that task's
 * agent. The task a document is opened from replaces the earlier choice.
 */
import { createEffect, createRoot, untrack } from 'solid-js';
import { createStore } from 'solid-js/store';
import { resumeSessionArgs } from '../../electron/shared/session-resume';
import { taskAgentOpensSessionPicker } from '../lib/agent-args';
import { errMessage } from '../lib/log';
import { setStore, store } from '../store/core';
import { agentChatProvider, isAgentChat } from '../store/agent-chat';
import { effectiveAgentId } from '../store/agent-select';
import { getAgentHookStatus } from '../store/agentHookStatus';
import { DRAFT_OPEN_MESSAGE, openNewTaskDraft } from '../store/navigation';
import { showNotification } from '../store/notification';
import { codeProjects, getProject, updateProject } from '../store/projects';
import { AgentPromptPastedError, holdInterruptedPromptPaste, sendPrompt } from '../store/tasks';
import { isAgentAskingQuestion, isAgentIdle } from '../store/taskStatus';
import type { Agent, Project, Task } from '../store/types';
import { isHiddenAgentTaskId } from './task-id';
import { markDocumentPromptUsed } from './store';
import { setRailTab } from './workspace-ui';

/** A task the document can use: open, with an agent, and not a hidden helper. */
function isUsableTask(task: Task | undefined): task is Task {
  return (
    !!task &&
    !task.collapsed &&
    !task.closingStatus &&
    !task.landingState &&
    !isHiddenAgentTaskId(task.id) &&
    !!task.agentIds[0]
  );
}

/** The project's document task, or undefined when none is set or it was closed or archived since. */
export function documentTaskFor(project: Pick<Project, 'documentTaskId'>): Task | undefined {
  const task = project.documentTaskId ? store.tasks[project.documentTaskId] : undefined;
  return isUsableTask(task) ? task : undefined;
}

/** Open tasks the document could use, in sidebar order. */
export function usableTasks(): Task[] {
  return store.taskOrder.map((id) => store.tasks[id]).filter(isUsableTask);
}

export function setDocumentTask(projectId: string, taskId: string | undefined): void {
  updateProject(projectId, { documentTaskId: taskId });
}

/**
 * The task the document uses once it exists: only while the document has none
 * (a task the user picked meanwhile stays), and set at creation, before the
 * agent is up; the picker gives way to the terminal when it appears.
 */
export function adoptTaskForDocument(projectId: string, taskId: string): void {
  const project = store.projects.find((p) => p.id === projectId);
  if (project && !documentTaskFor(project)) setDocumentTask(projectId, taskId);
}

/** Tasks started from a document's Agent panel and still being created, counted per document project. */
const [startingTasks, setStartingTasks] = createStore<Record<string, number>>({});

/** True while a task started from this document is being created; the picker shows it working. */
export function isDocumentTaskStarting(projectId: string): boolean {
  return (startingTasks[projectId] ?? 0) > 0;
}

/** Marks a task creation for the document until it settles, whether it succeeds or fails. */
export function trackDocumentTaskStart(projectId: string, creation: Promise<unknown>): void {
  setStartingTasks(projectId, (n) => (n ?? 0) + 1);
  const done = () => setStartingTasks(projectId, (n) => Math.max(0, (n ?? 1) - 1));
  // The caller reports a failed start; settling either way only ends the wait here.
  void creation.then(done, done);
}

/** The code project whose folder holds the document's file; the innermost one when nested. */
export function projectContainingDocument(project: Project): Project | undefined {
  const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
  const file = normalize(agentFilePath(project, project.documentPath ?? ''));
  const holders = codeProjects().filter((p) => file.startsWith(`${normalize(p.path)}/`));
  return holders.sort((a, b) => b.path.length - a.path.length)[0];
}

/** Opens the New task form, in the document's project when it lies in one; the task becomes the document's. */
export function startTaskForDocument(project: Project): void {
  const opened = openNewTaskDraft({
    prompt: '',
    projectId: projectContainingDocument(project)?.id ?? null,
    documentProjectId: project.id,
  });
  // An open draft keeps its own fields, so a task started from it would not be the document's.
  if (!opened) showNotification(DRAFT_OPEN_MESSAGE);
}

/** The path the task's agent can open: a quick edit's original file, else the absolute path. */
export function agentFilePath(project: Project, documentPath: string): string {
  if (project.quickEditSource) return project.quickEditSource;
  return `${project.path.replace(/[\\/]+$/, '')}/${documentPath}`;
}

function opensPicker(task: Task, agent: Agent): boolean {
  return taskAgentOpensSessionPicker(
    agent.def,
    task,
    agent.resumed,
    agent.id,
    task.agentSessionIds?.[agent.id],
  );
}

function hasTerminalInput(task: Task, agentId: string): boolean {
  return !!(task.agentIds[0] === agentId
    ? task.terminalInputPending
    : store.agents[agentId]?.terminalInputPending);
}

export type TaskAgentState =
  | 'working'
  | 'waiting for you'
  | 'unsent input'
  | 'pick a session'
  | 'exited'
  | 'idle';

/** The selected pane's state, or that of the original recipient while a prompt waits. */
export function taskAgentState(task: Task, agentId = effectiveAgentId(task)): TaskAgentState {
  const agent = agentId && store.agents[agentId];
  if (!agent) return 'exited';
  if (!isAgentChat(task, agentId)) {
    if (agent.status === 'exited') return 'exited';
    if (opensPicker(task, agent)) return 'pick a session';
    if (hasTerminalInput(task, agentId)) return 'unsent input';
    if (getAgentHookStatus(agentId)?.state === 'waiting') return 'waiting for you';
  }
  if (isAgentAskingQuestion(agentId)) return 'waiting for you';
  return isAgentIdle(agentId) ? 'idle' : 'working';
}

/** The task's agent waits for an answer: Claude says so through hooks, the rest through terminal output. */
export function isDocumentTaskWaiting(projectId: string): boolean {
  const project = store.projects.find((p) => p.id === projectId);
  const task = project && documentTaskFor(project);
  return (
    !!task &&
    task.agentIds.some(
      (id) => getAgentHookStatus(id)?.state === 'waiting' || isAgentAskingQuestion(id),
    )
  );
}

interface SendOptions {
  /** Flush edits and verify the document just before sending, even after a wait. */
  beforeDelivery?: () => Promise<void>;
  onDelivered?: () => void | Promise<void>;
  onTakenBack?: () => void;
}

interface DocumentPrompt extends SendOptions {
  projectId: string;
  agentId: string;
  generation: number;
  chat: boolean;
  sessionId?: string;
  text: string;
}

// One instruction per task. The task's own initial prompt and composer are independent.
const [queued, setQueued] = createStore<Record<string, DocumentPrompt | undefined>>({});
const sending = new Set<string>();

export function queuedDocumentAgentId(task: Task): string | undefined {
  return queued[task.id]?.agentId;
}

export function hasQueuedDocumentPrompt(task: Task): boolean {
  return queued[task.id] !== undefined;
}

export function takeBackDocumentPrompt(task: Task): void {
  const prompt = queued[task.id];
  setQueued(task.id, undefined);
  prompt?.onTakenBack?.();
}

function recipientSessionId(task: Task, agentId: string): string | undefined {
  if (!isAgentChat(task, agentId)) return task.agentSessionIds?.[agentId];
  return agentChatProvider(agentId) === 'claude'
    ? task.claudeChatSessionId
    : task.codexChatThreadId;
}

function sameRecipient(task: Task, prompt: DocumentPrompt): boolean {
  const { agentId, generation, sessionId } = prompt;
  const agent = store.agents[agentId];
  const project = getProject(prompt.projectId);
  return (
    !!project &&
    documentTaskFor(project) === task &&
    task.agentIds.includes(agentId) &&
    agent?.taskId === task.id &&
    isAgentChat(task, agentId) === prompt.chat &&
    // A positional resume such as "resume --last" can reopen another pane's conversation.
    (agent.generation === generation ||
      (!prompt.chat &&
        agent.resumed &&
        !!sessionId &&
        !!resumeSessionArgs(agent.def.command, sessionId))) &&
    recipientSessionId(task, agentId) === sessionId
  );
}

async function deliver(task: Task, prompt: DocumentPrompt): Promise<void> {
  const { agentId, text } = prompt;
  const waiting = queued[task.id] === prompt;
  const generation = store.agents[agentId]?.generation;
  const assertDocumentTarget = () => {
    const agent = store.agents[agentId];
    if (
      !sameRecipient(task, prompt) ||
      !agent ||
      (!prompt.chat && agent.status !== 'running') ||
      agent.generation !== generation
    )
      throw new Error('The task or agent changed. Check the terminal and send again.');
    const state = taskAgentState(task, agentId);
    if (state === 'pick a session' || state === 'unsent input')
      throw new Error('Check the session and unsent input in the terminal before sending again.');
    if (state !== 'idle') throw new Error('The agent is busy. Check the terminal and send again.');
  };

  let writing = false;
  sending.add(task.id);
  try {
    if (prompt.beforeDelivery) await prompt.beforeDelivery();
    if (waiting && queued[task.id] !== prompt) return;
    if (waiting && sameRecipient(task, prompt) && taskAgentState(task, agentId) !== 'idle') {
      deliverWhenIdle(task, prompt);
      return;
    }
    assertDocumentTarget();
    writing = true;
    if (waiting) setQueued(task.id, undefined);
    await sendPrompt(task.id, agentId, text, { assertDocumentTarget });
  } catch (err) {
    // Take back is still available while the document saves.
    if (waiting && !writing && queued[task.id] !== prompt) return;
    if (err instanceof AgentPromptPastedError) {
      if (
        !holdInterruptedPromptPaste(task.id, agentId, generation, {}) &&
        store.agents[agentId]?.generation === generation
      )
        setStore('agents', agentId, 'terminalInputPending', true);
    }
    if (!waiting) throw err;
    if (queued[task.id] === prompt) setQueued(task.id, undefined);
    prompt.onTakenBack?.();
    showNotification(`Could not send to the agent: ${errMessage(err)}`, { tone: 'error' });
    return;
  } finally {
    sending.delete(task.id);
  }
  await prompt.onDelivered?.();
}

/** Keep an exited pane's prompt for a resume, but never follow a tab change or a new conversation. */
function deliverWhenIdle(task: Task, prompt: DocumentPrompt): void {
  createRoot((dispose) => {
    createEffect(() => {
      if (queued[task.id] !== prompt) return dispose();
      if (!sameRecipient(task, prompt)) {
        dispose();
        untrack(() => takeBackDocumentPrompt(task));
        return;
      }
      if (taskAgentState(task, prompt.agentId) !== 'idle') return;
      dispose();
      untrack(() => void deliver(task, prompt));
    });
  });
}

export async function sendToDocumentTask(
  project: Project,
  text: string,
  options: SendOptions = {},
): Promise<void> {
  setRailTab('terminal');
  const task = documentTaskFor(project);
  const agentId = task && effectiveAgentId(task);
  const agent = agentId && store.agents[agentId];
  if (!task || !agent || agent.taskId !== task.id) throw new Error('Pick a task first.');
  if (hasQueuedDocumentPrompt(task) || sending.has(task.id))
    throw new Error('The agent has not taken the previous instruction yet.');
  const state = taskAgentState(task, agent.id);
  if (state === 'pick a session')
    throw new Error("Pick the session in the task's terminal first, then send again.");

  const prompt = {
    projectId: project.id,
    agentId: agent.id,
    generation: agent.generation,
    chat: isAgentChat(task, agent.id),
    sessionId: recipientSessionId(task, agent.id),
    text,
    ...options,
  };
  // Leaving the document during a save must not discard the file under this request.
  markDocumentPromptUsed(project);
  if (state === 'idle') return deliver(task, prompt);
  setQueued(task.id, prompt);
  const waiting = queued[task.id];
  if (waiting) deliverWhenIdle(task, waiting);
}
