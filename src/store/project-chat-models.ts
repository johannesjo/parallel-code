// Project chat's front desk and strategist models; the pure rules are in
// `src/lib/project-chat-models.ts`.

import type { ModelChoice } from '../../electron/shared/ask-code-models';
import { isKanbanAgentTaskId } from '../documents/task-id';
import type { AgentDef } from '../ipc/types';
import { modelProvider } from '../lib/agent-args';
import { reviewerWithModel, withoutExtraModelArgs } from '../lib/agent-handoff';
import {
  frontDeskChoice,
  strategistChoice,
  type ProjectChatModels,
  type StrategistChoice,
} from '../lib/project-chat-models';
import { setStore, store } from './core';
import type { Task } from './types';

export function projectChatModels(projectId: string): ProjectChatModels | undefined {
  return store.projects.find((p) => p.id === projectId)?.projectChatModels;
}

/** Replaces the project's model choices; they apply from Project chat's next session. */
export function setProjectChatModels(projectId: string, models: ProjectChatModels): void {
  const index = store.projects.findIndex((p) => p.id === projectId);
  // Set from the project, which replaces the object instead of merging into it.
  if (index >= 0) setStore('projects', index, { projectChatModels: models });
}

/**
 * The agent def a task's session launches with: Project chat's carries its front
 * desk model and level, in place of what the agent's own args set. Applied at
 * launch, not stored on the task, so a changed choice reaches an existing chat.
 */
export function launchAgentDef(task: Pick<Task, 'id' | 'projectId'>, def: AgentDef): AgentDef {
  const choice = frontDeskFor(task, def);
  return choice ? reviewerWithModel(def, choice.model, choice.effort) : def;
}

/**
 * The agent def a task that `creator` asks for starts with: the creator's own. A model
 * or level added to Project chat's pane through "Resume with flags…" is for the chat
 * alone: extra flags come last, so in its tasks they would beat the agent's own model
 * and one chosen for the task.
 */
export function newTaskAgentDef(creator: Pick<Task, 'id' | 'agentIds'>): AgentDef | undefined {
  const agentId = creator.agentIds[0];
  const def = agentId ? store.agents[agentId]?.def : undefined;
  return def && isKanbanAgentTaskId(creator.id) ? withoutExtraModelArgs(def) : def;
}

/** Project chat's front desk choice for this agent; undefined for other tasks and agents. */
export function frontDeskFor(
  task: Pick<Task, 'id' | 'projectId'>,
  def: AgentDef,
): ModelChoice | undefined {
  const provider = modelProvider(def);
  if (!isKanbanAgentTaskId(task.id) || !provider) return undefined;
  return frontDeskChoice(provider, projectChatModels(task.projectId));
}

/** Who answers Project chat's consults; undefined for any other task. */
export function projectChatStrategist(taskId: string): StrategistChoice | undefined {
  const task = store.tasks[taskId];
  if (!task || !isKanbanAgentTaskId(taskId)) return undefined;
  const def = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
  return strategistChoice(def && modelProvider(def), projectChatModels(task.projectId));
}
