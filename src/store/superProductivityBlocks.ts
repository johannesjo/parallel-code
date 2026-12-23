/**
 * The model request behind grouping Super Productivity tasks by block: one
 * call returns a task's title, its block of today's plan, and its category.
 *
 * Kept free of imports from superProductivity.ts and tasks.ts, which (directly
 * or not) use it.
 */
import {
  buildTaskBlockPrompt,
  parseTaskBlockReply,
  type SpPlacement,
  type SpTag,
} from '../../electron/shared/super-productivity-blocks';
import { TASK_NAME_MODELS } from '../../electron/shared/task-name-model';
import { startModelRequest } from '../lib/model-request';
import { warn as logWarn } from '../lib/log';
import { store } from './core';
import type { Task } from './types';

/** The backend runs few model requests at once and refuses more, so a burst of
 *  new tasks waits here and leaves room for reviews and cards. */
const MAX_CONCURRENT = 2;
let running = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await run();
  } finally {
    // Hand the slot over rather than freeing it: a newcomer must not slip in between.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export interface PickedPlacement extends SpPlacement {
  title: string;
}

/** Ask the task-naming model; null when it fails or gives no usable answer. */
export async function pickSpPlacement(
  task: Pick<Task, 'id' | 'projectId' | 'worktreePath'>,
  prompt: string,
  blocks: readonly SpTag[],
  categories: readonly SpTag[],
): Promise<PickedPlacement | null> {
  try {
    const reply = await withSlot(
      () =>
        startModelRequest({
          prompt: buildTaskBlockPrompt({
            prompt,
            blockTitles: blocks.map((b) => b.title),
            categoryTitles: categories.map((c) => c.title),
          }),
          cwd: task.worktreePath,
          settings: TASK_NAME_MODELS[store.taskNameModel],
          agentEnvFiles: store.agentEnvFiles,
          projectId: task.projectId,
          taskId: task.id,
          purpose: 'task-block',
        }).result,
    );
    const parsed = parseTaskBlockReply(reply, {
      blocks: blocks.length,
      categories: categories.length,
    });
    if (!parsed) {
      logWarn('super-productivity', 'Model returned no usable block', {
        reply: reply.slice(0, 200),
      });
      return null;
    }
    const block = parsed.blockIndex === undefined ? undefined : blocks[parsed.blockIndex];
    const category =
      parsed.categoryIndex === undefined ? undefined : categories[parsed.categoryIndex];
    return {
      title: parsed.title,
      ...(block ? { blockId: block.id } : {}),
      ...(category ? { categoryTagId: category.id } : {}),
    };
  } catch (err) {
    logWarn('super-productivity', 'Model could not sort the task into a block', {
      err: String(err),
    });
    return null;
  }
}
