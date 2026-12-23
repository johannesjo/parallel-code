import { store } from '../store/core';
import { getTaskAttentionState } from '../store/taskStatus';
import { documentStore, reviewableRuns } from './store';
import { documentTaskFor } from './document-task';

/**
 * What a document workspace is doing, for its board card and sidebar row.
 * `none` while no agent runs and nothing waits; `review` while a finished
 * request for proposals has some to accept or reject.
 */
export type DocWorkState = 'none' | 'idle' | 'active' | 'review' | 'needs_input' | 'error';

/** Whether the document task's agent process is up, working or not. */
function hasRunningAgent(taskId: string): boolean {
  const agentIds = store.tasks[taskId]?.agentIds ?? [];
  return agentIds.some((id) => store.agents[id]?.status === 'running');
}

/** Runs are loaded for the open document only; other documents report their agent alone. */
function openRuns(projectId: string): { running: boolean; reviewable: boolean } {
  if (documentStore.projectId !== projectId) return { running: false, reviewable: false };
  return {
    running: documentStore.runOrder.some((id) => documentStore.runs[id]?.status === 'running'),
    reviewable: reviewableRuns().length > 0,
  };
}

/**
 * The document's state, ranked as a task card's: a question or failure first,
 * then proposals waiting on you, then work in progress.
 */
export function docWorkState(projectId: string): DocWorkState {
  // The document has no agent of its own: it reports its task's.
  const project = store.projects.find((p) => p.id === projectId);
  const taskId = project && documentTaskFor(project)?.id;
  const agentUp = !!taskId && hasRunningAgent(taskId);
  const attention = taskId && agentUp ? getTaskAttentionState(taskId) : 'idle';
  if (attention === 'needs_input' || attention === 'error') return attention;
  const runs = openRuns(projectId);
  if (runs.reviewable) return 'review';
  if (attention === 'active' || runs.running) return 'active';
  return agentUp ? 'idle' : 'none';
}

const LABELS: Record<DocWorkState, string> = {
  none: 'Document',
  idle: 'Idle',
  active: 'Working',
  review: 'Ready for review',
  needs_input: 'Needs input',
  error: 'Failed',
};

/** The state as the card's status line reads it. */
export function docWorkLabel(state: DocWorkState): string {
  return LABELS[state];
}
