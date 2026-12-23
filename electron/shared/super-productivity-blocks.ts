/**
 * Pure rules for grouping Super Productivity tasks by block. A block is a
 * top-level task there: one the user planned for today, or the one "Unplanned"
 * task per project that Parallel Code keeps for everything else. Tasks created
 * from Parallel Code become subtasks of one of them.
 *
 * Tags are optional. Without any, every task planned for today in the project
 * is a block, so grouping by block works without setup.
 */
import type { SpTaskSummary } from './super-productivity.js';
import {
  TASK_NAME_PROMPT_LIMIT,
  buildTaskNamePrompt,
  parseModelTaskName,
} from './task-name-model.js';

export const SP_GROUPINGS = ['off', 'project', 'block'] as const;
export type SpGrouping = (typeof SP_GROUPINGS)[number];

export function isSpGrouping(value: unknown): value is SpGrouping {
  return (SP_GROUPINGS as readonly unknown[]).includes(value);
}

export interface SpTag {
  id: string;
  title: string;
}

/** A top-level Super Productivity task, with what decides whether it is a block. */
export interface SpBlockTask extends SpTaskSummary {
  tagIds: string[];
  /** Imported from an issue provider: finishing its work finishes the issue. */
  hasIssue: boolean;
}

/** Where a task goes; no block means the project's Unplanned task. */
export interface SpPlacement {
  blockId?: string;
  /** Kind of work, tagged on the subtask when it lands in Unplanned. A planned
   *  block carries the tag itself, and time would count twice with both. */
  categoryTagId?: string;
}

/** The New task form's choice: let the model pick, Unplanned, or a block's id. */
export type SpBlockChoice = 'auto' | 'unplanned' | (string & {});

/** How long creating a task waits for the model before it goes to Unplanned. */
export const SP_BLOCK_WAIT_MS = 8_000;
/** Most blocks or categories one request lists: a day has a handful. */
const MAX_LISTED = 20;
const MAX_LISTED_TITLE_CHARS = 120;
/** The tagged prompt excerpt, both lists, and the wrapping tags. */
export const TASK_BLOCK_PROMPT_LIMIT =
  TASK_NAME_PROMPT_LIMIT + 2 * MAX_LISTED * (MAX_LISTED_TITLE_CHARS + 10) + 200;

/** The blocks the user planned for today, from the open tasks on Today. */
export function selectPlannedBlocks(
  today: readonly SpBlockTask[],
  options: {
    categoryTagIds: readonly string[];
    unplannedTagId?: string;
    /** Tasks that are Parallel Code's own: linked ones and Unplanned tasks. */
    excludedIds: ReadonlySet<string>;
  },
): SpBlockTask[] {
  const { categoryTagIds, unplannedTagId, excludedIds } = options;
  return today.filter(
    (task) =>
      !task.isDone &&
      task.parentId === null &&
      !task.hasIssue &&
      !excludedIds.has(task.id) &&
      (unplannedTagId === undefined || !task.tagIds.includes(unplannedTagId)) &&
      (categoryTagIds.length === 0 || task.tagIds.some((id) => categoryTagIds.includes(id))),
  );
}

export function toSpUnplannedTitle(tagTitle: string | undefined, projectName: string): string {
  return `${tagTitle?.trim() || 'Unplanned'}: ${projectName.trim()}`;
}

/** The tags offered for a start, and the names that count as each: the first is
 *  the one created when none of them exists. */
const UNPLANNED_TAG_NAMES = ['Unplanned', 'Ungeplant'];
const CATEGORY_TAG_NAMES = [
  ['Bugfix', 'Bug', 'Bugfixing'],
  ['Feature'],
  ['Maintenance', 'Wartung'],
  ['Community'],
  ['Exploration', 'Research'],
  ['Business'],
  ['Meeting', 'Meetings'],
];

function findTag(tags: readonly SpTag[], names: readonly string[]): SpTag | undefined {
  const known = names.map((name) => name.toLowerCase());
  return tags.find((tag) => known.includes(tag.title.trim().toLowerCase()));
}

/** A starting selection by name, so tags set up the usual way need no picking. */
export function suggestSpBlockTags(tags: readonly SpTag[]): {
  unplannedTagId?: string;
  categoryTagIds: string[];
} {
  return {
    unplannedTagId: findTag(tags, UNPLANNED_TAG_NAMES)?.id,
    categoryTagIds: CATEGORY_TAG_NAMES.flatMap((names) => findTag(tags, names)?.id ?? []),
  };
}

/** Titles of the suggested tags that don't exist yet under any of their names. */
export function missingSpBlockTags(tags: readonly SpTag[]): string[] {
  return [UNPLANNED_TAG_NAMES, ...CATEGORY_TAG_NAMES]
    .filter((names) => !findTag(tags, names))
    .map((names) => names[0]);
}

// ---------------------------------------------------------------------------
// The model request

function numberedList(tag: string, titles: readonly string[]): string {
  // One line each, without angle brackets: a title must not close the list early.
  const lines = titles.slice(0, MAX_LISTED).map((title, i) => {
    const text = title.replace(/[<>\s]+/g, ' ').trim();
    return `${i + 1}. ${text.slice(0, MAX_LISTED_TITLE_CHARS)}`;
  });
  return `<${tag}>\n${lines.join('\n')}\n</${tag}>`;
}

export function buildTaskBlockPrompt(input: {
  prompt: string;
  blockTitles: readonly string[];
  categoryTitles: readonly string[];
}): string {
  return [
    buildTaskNamePrompt(input.prompt),
    numberedList('blocks', input.blockTitles),
    numberedList('categories', input.categoryTitles),
  ].join('\n');
}

export interface TaskBlockReply {
  /** '' when the reply holds no usable title. */
  title: string;
  /** Index into the listed blocks and categories; undefined when none fits. */
  blockIndex?: number;
  categoryIndex?: number;
}

function listIndex(value: unknown, count: number): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= Math.min(count, MAX_LISTED)
    ? value - 1
    : undefined;
}

/** The model's answer, or null when it isn't the requested JSON object. */
export function parseTaskBlockReply(
  reply: string,
  counts: { blocks: number; categories: number },
): TaskBlockReply | null {
  // Models sometimes fence the object or lead in with a sentence.
  const json = reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { title, block, category } = parsed as Record<string, unknown>;
  return {
    title: typeof title === 'string' ? parseModelTaskName(title) : '',
    blockIndex: listIndex(block, counts.blocks),
    categoryIndex: listIndex(category, counts.categories),
  };
}
