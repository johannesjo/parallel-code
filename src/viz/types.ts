/** How a task is doing, in the words a visualization is given. */
export type VizStatus = 'working' | 'needs-you' | 'done' | 'failed' | 'idle';
export type VizAgentStatus = 'working' | 'idle' | 'exited';

export interface VizAgent {
  id: string;
  name: string;
  status: VizAgentStatus;
  /** Sub-agents and background commands the agent runs now; left out when none. */
  work?: VizWork[];
}

/** A sub-agent (or workflow) or a background command an agent runs beside its turn. */
export interface VizWork {
  id: string;
  kind: 'subagent' | 'process';
  /** Since when it runs, in milliseconds since 1970. */
  since: number;
}

/** Why a task waits on the user, as the app's Needs you list says it. */
export interface VizAttention {
  kind: 'question' | 'review' | 'problem';
  /** The list's own words, such as "Approve request" or "Review result". */
  label: string;
  /** Since when, in milliseconds since 1970; left out where the app has no time for it. */
  since?: number;
}
export interface VizTask {
  id: string;
  name: string;
  projectId: string;
  /** The task that started this one, when that task is still open. */
  parentId?: string;
  status: VizStatus;
  /** Lines the branch's commits changed since its base; absent while unknown. */
  lines?: VizLines;
  /** Present while the task waits on the user: its most pressing reason. */
  attention?: VizAttention;
  agents: VizAgent[];
}

export interface VizLines {
  added: number;
  removed: number;
}

export interface VizProject {
  id: string;
  name: string;
  color: string;
}

/**
 * Everything a visualization is told about the app: names, states and line counts only,
 * never prompts, agent output or paths.
 */
export interface VizSnapshot {
  version: 1;
  projects: VizProject[];
  tasks: VizTask[];
}

/** A box in the visualization's window, in CSS pixels from its top left corner. */
export interface VizRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** What a visualization may ask the app to do. */
export type VizAction =
  | { action: 'openTask'; taskId: string }
  | { action: 'finishTask'; taskId: string }
  /**
   * The app's own panel over the visualization, where the user answers the task's agent;
   * beside `near`, where the page drew the task, when it says.
   */
  | { action: 'answerTask'; taskId: string; near?: VizRect }
  | { action: 'stopAgent'; taskId: string }
  | { action: 'sendMessage'; taskId: string; text: string }
  | { action: 'newTask'; projectId: string; prompt: string; name?: string }
  /** The app's own New Task panel, filled in; the user starts the task from there. */
  | { action: 'openNewTask'; projectId?: string; prompt: string };

/** A message from the visualization's frame, once checked. */
export type VizFrameMessage =
  | { type: 'ready' }
  | { type: 'close' }
  | { type: 'action'; id: number; action: VizAction };

/** A visualization the app can show: one self-contained HTML page. */
export interface VizPage {
  id: string;
  name: string;
  html: string;
  /** Ships with the app, so its actions need no permission and it cannot be removed. */
  builtIn?: boolean;
  /** Digest of the page the user allowed to act; void once the page changes. */
  grantedDigest?: string;
}
