/**
 * Super Productivity integration: track time on the focused task, keep task
 * titles in sync, and complete the linked task when a task is merged or
 * closed. Every request goes through the main process (the token lives
 * there); the rules themselves are pure and live in
 * electron/shared/super-productivity.ts.
 *
 * Kept free of imports from tasks.ts/navigation.ts, which call into it.
 */
import { createEffect, createRoot, createSignal, on, untrack, type Accessor } from 'solid-js';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { warn as logWarn } from '../lib/log';
import { parseGitHubUrl } from '../lib/github-url';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { store, setStore } from './core';
import { showNotification } from './notification';
import { createFocusClock } from '../lib/focusClock';
import {
  buildSpDoneNote,
  decideSpFocusAction,
  resolveSpTitleSync,
  SP_FOCUS_SETTLE_MS,
  SP_MAX_BATCH_IDS,
  toSpGroupTitle,
  toSpTitle,
  type SpBannerReason,
  type SpConnectionState,
  type SpProject,
  type SpResult,
  type SpTaskDetail,
  type SpTaskSummary,
  type SpTrackingState,
} from '../../electron/shared/super-productivity';
import {
  missingSpBlockTags,
  selectPlannedBlocks,
  SP_BLOCK_WAIT_MS,
  suggestSpBlockTags,
  toSpUnplannedTitle,
  type SpBlockChoice,
  type SpBlockTask,
  type SpGrouping,
  type SpPlacement,
  type SpTag,
} from '../../electron/shared/super-productivity-blocks';
import { pickSpPlacement } from './superProductivityBlocks';

/** Shortest gap between title refreshes started by the window regaining focus. */
export const TITLE_REFRESH_MIN_MS = 30_000;

const CONNECTION_STATES: ReadonlySet<string> = new Set<SpConnectionState>([
  'not_configured',
  'unreachable',
  'disabled',
  'unauthorized',
  'not_ready',
]);

const [spConnection, setSpConnection] = createSignal<SpConnectionState>('not_configured');
export { spConnection };

export interface SpBanner {
  taskId: string;
  reason: SpBannerReason;
  trackingTitle?: string;
}

const [spBanner, setSpBanner] = createSignal<SpBanner | null>(null);
export { spBanner };

/** Bumped when the token is saved or removed: a reply to a request made
 *  before that must not bring back the old connection state. */
let connectionGen = 0;

async function callSp<T>(channel: IPC, args?: Record<string, unknown>): Promise<SpResult<T>> {
  const gen = connectionGen;
  let res: SpResult<T>;
  try {
    res = await invoke<SpResult<T>>(channel, args);
  } catch (err) {
    logWarn('super-productivity', 'IPC call failed', { channel, err: String(err) });
    return { ok: false, reason: 'error' };
  }
  // A reply to a request made before the token changed says nothing about the
  // connection now; the result itself (a task created, say) still stands.
  if (gen !== connectionGen) return res;
  if (res.ok) setSpConnection('connected');
  else if (CONNECTION_STATES.has(res.reason)) setSpConnection(res.reason as SpConnectionState);
  return res;
}

function isEnabled(): boolean {
  return spConnection() !== 'not_configured';
}

/** A task whose focus is the user's attention: not a document workspace's
 *  hidden agent task, and not on its way out. Plain terminals aren't tasks. */
function isTrackableTask(taskId: string): boolean {
  const task = store.tasks[taskId];
  return !!task && !isHiddenAgentTaskId(taskId) && !task.closingStatus && !task.collapsed;
}

// ---------------------------------------------------------------------------
// Connection

/** A token saved while Super Productivity was unreachable still gets its
 *  projects matched — on the first successful check afterwards. */
let autoMapPending = false;

export async function refreshSpConnection(): Promise<SpConnectionState> {
  const gen = connectionGen;
  try {
    const state = await invoke<SpConnectionState>(IPC.SuperProductivityGetState);
    if (gen !== connectionGen) return spConnection();
    setSpConnection(state);
    if (state === 'connected' && autoMapPending) {
      autoMapPending = false;
      await autoMapProjectsByName();
    }
    return state;
  } catch (err) {
    logWarn('super-productivity', 'Could not read connection state', { err: String(err) });
    return spConnection();
  }
}

/** Save the access token; on success, match projects by name. Throws on a malformed token. */
export async function connectSuperProductivity(token: string): Promise<SpConnectionState> {
  const gen = ++connectionGen;
  const state = await invoke<SpConnectionState>(IPC.SuperProductivitySetToken, { token });
  if (gen !== connectionGen) return spConnection();
  setSpConnection(state);
  autoMapPending = state !== 'connected';
  if (state === 'connected') await autoMapProjectsByName();
  return state;
}

export async function disconnectSuperProductivity(): Promise<void> {
  connectionGen++;
  await invoke(IPC.SuperProductivityClearToken);
  autoMapPending = false;
  setSpConnection('not_configured');
  setSpBanner(null);
}

// ---------------------------------------------------------------------------
// Projects

export async function listSpProjects(): Promise<SpProject[] | null> {
  const res = await callSp<SpProject[]>(IPC.SuperProductivityListProjects);
  return res.ok ? res.value : null;
}

export function setProjectSpMapping(projectId: string, spProjectId: string | undefined): void {
  const idx = store.projects.findIndex((p) => p.id === projectId);
  if (idx >= 0) setStore('projects', idx, 'superProductivityProjectId', spProjectId);
}

/** Choose how tasks are grouped; it applies to tasks linked from then on. */
export function setSpGrouping(grouping: SpGrouping): void {
  setStore('superProductivityGrouping', grouping);
}

/** Let a model pick the block (off by default: it sends the prompt and block titles). */
export function setSpPickBlock(enabled: boolean): void {
  setStore('superProductivityPickBlock', enabled);
}

export function setProjectSpPickBlock(projectId: string, enabled: boolean): void {
  const idx = store.projects.findIndex((p) => p.id === projectId);
  if (idx >= 0)
    setStore('projects', idx, 'superProductivityPickBlock', enabled ? undefined : false);
}

export async function listSpTags(): Promise<SpTag[] | null> {
  const res = await callSp<SpTag[]>(IPC.SuperProductivityListTags);
  return res.ok ? res.value : null;
}

export function setSpUnplannedTag(tag: SpTag | undefined): void {
  setStore('superProductivityUnplannedTag', tag && { id: tag.id, title: tag.title });
  // One tag can't be both: every Unplanned task would count as a planned block.
  if (tag) setSpCategoryTag(tag, false);
}

export function setSpCategoryTag(tag: SpTag, enabled: boolean): void {
  const others = store.superProductivityCategoryTags.filter((t) => t.id !== tag.id);
  setStore(
    'superProductivityCategoryTags',
    enabled ? [...others, { id: tag.id, title: tag.title }] : others,
  );
}

/**
 * Create the suggested tags that are missing over there and pick all of them.
 * Resolves to the tags that exist then, or to why it stopped.
 */
export async function createSuggestedSpTags(): Promise<SpResult<SpTag[]>> {
  const listed = await callSp<SpTag[]>(IPC.SuperProductivityListTags);
  if (!listed.ok) return listed;
  const tags = [...listed.value];
  for (const title of missingSpBlockTags(tags)) {
    const created = await callSp<SpTag>(IPC.SuperProductivityCreateTag, { title });
    if (!created.ok) return created;
    tags.push(created.value);
  }
  const { unplannedTagId, categoryTagIds } = suggestSpBlockTags(tags);
  if (!store.superProductivityUnplannedTag)
    setSpUnplannedTag(tags.find((t) => t.id === unplannedTagId));
  for (const tag of tags) {
    if (categoryTagIds.includes(tag.id) && tag.id !== store.superProductivityUnplannedTag?.id)
      setSpCategoryTag(tag, true);
  }
  return { ok: true, value: tags };
}

/** Pick tags with well-known names while none are picked, so the usual setup needs no clicks. */
export function applySuggestedSpTags(tags: readonly SpTag[]): void {
  if (store.superProductivityUnplannedTag || store.superProductivityCategoryTags.length > 0) return;
  const { unplannedTagId, categoryTagIds } = suggestSpBlockTags(tags);
  setSpUnplannedTag(tags.find((t) => t.id === unplannedTagId));
  for (const tag of tags) if (categoryTagIds.includes(tag.id)) setSpCategoryTag(tag, true);
}

/** Set how much focus a task needs before it is added to Super Productivity. */
export function setSpMinFocusMs(ms: number): void {
  setStore('superProductivityMinFocusMs', ms);
}

const creatingGroups = new Map<string, Promise<string | null>>();

/** The project's group task, created when there is none (or it was finished,
 *  deleted, or belongs to another Super Productivity project by now). */
function ensureSpGroupTask(
  projectId: string,
  spProjectId: string | undefined,
): Promise<string | null> {
  const pending = creatingGroups.get(projectId);
  if (pending) return pending;
  const found = findOrCreateSpGroupTask(projectId, spProjectId).finally(() =>
    creatingGroups.delete(projectId),
  );
  creatingGroups.set(projectId, found);
  return found;
}

async function findOrCreateSpGroupTask(
  projectId: string,
  spProjectId: string | undefined,
): Promise<string | null> {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const existing = project.superProductivityGroupTaskId;
  if (existing) {
    const res = await callSp<SpTaskDetail>(IPC.SuperProductivityGetTask, { taskId: existing });
    if (res.ok) {
      const group = res.value;
      const sameProject = !spProjectId || group.projectId === spProjectId;
      if (!group.isDone && !group.parentId && sameProject) return existing;
    } else if (res.reason !== 'not_found') {
      return null;
    }
  }
  const res = await callSp<SpTaskSummary>(IPC.SuperProductivityCreateTask, {
    title: toSpGroupTitle(project.name),
    ...(spProjectId ? { projectId: spProjectId } : {}),
  });
  if (!res.ok) return null;
  const idx = store.projects.findIndex((p) => p.id === projectId);
  if (idx >= 0) setStore('projects', idx, 'superProductivityGroupTaskId', res.value.id);
  return res.value.id;
}

/** Map still-unmapped projects to the Super Productivity project with the same name (unique, case-insensitive). */
async function autoMapProjectsByName(): Promise<void> {
  const spProjects = await listSpProjects();
  if (!spProjects) return;
  const byName = new Map<string, SpProject | null>();
  for (const p of spProjects) {
    const key = p.title.trim().toLowerCase();
    byName.set(key, byName.has(key) ? null : p);
  }
  for (const project of store.projects) {
    if (project.superProductivityProjectId) continue;
    const match = byName.get(project.name.trim().toLowerCase());
    if (match) setProjectSpMapping(project.id, match.id);
  }
}

// ---------------------------------------------------------------------------
// Blocks

function groupsByBlock(): boolean {
  return store.superProductivityGrouping === 'block';
}

/** Today's planned blocks of the project; empty without a linked Super
 *  Productivity project, null when Super Productivity can't be asked. */
export async function listPlannedSpBlocks(projectId: string): Promise<SpBlockTask[] | null> {
  const project = store.projects.find((p) => p.id === projectId);
  // Blocks of other projects never show up here, nor reach the model.
  if (!project?.superProductivityProjectId) return [];
  const res = await callSp<SpBlockTask[]>(IPC.SuperProductivityListToday, {
    projectId: project.superProductivityProjectId,
  });
  if (!res.ok) return null;
  const excludedIds = new Set<string>();
  for (const p of store.projects) {
    if (p.superProductivityGroupTaskId) excludedIds.add(p.superProductivityGroupTaskId);
  }
  for (const task of Object.values(store.tasks)) {
    if (task?.superProductivity) excludedIds.add(task.superProductivity.taskId);
  }
  return selectPlannedBlocks(res.value, {
    categoryTagIds: store.superProductivityCategoryTags.map((t) => t.id),
    unplannedTagId: store.superProductivityUnplannedTag?.id,
    excludedIds,
  });
}

/** Whether a model picks the block for tasks of this project. */
export function picksSpBlock(projectId: string | null | undefined): boolean {
  return (
    groupsByBlock() &&
    store.superProductivityPickBlock &&
    isEnabled() &&
    store.projects.find((p) => p.id === projectId)?.superProductivityPickBlock !== false
  );
}

/** Tasks being sorted, resolving to the title the model gave (or ''). */
const sorting = new Map<string, Promise<string>>();
/** Tasks the model was asked about: a failed answer is not asked for again. */
const asked = new Set<string>();

/** The placement the user or the model chose; an agent-spawned subtask goes with its coordinator. */
function placementOf(taskId: string): SpPlacement | undefined {
  const task = store.tasks[taskId];
  const parent = task?.coordinatedBy ? store.tasks[task.coordinatedBy] : undefined;
  return task?.superProductivityPlacement ?? parent?.superProductivityPlacement;
}

/**
 * Have the model sort a task into a block, once. Resolves to its title for the
 * task, or '' when it wasn't asked or gave none. Safe to call for every task:
 * it does nothing unless blocks and the model are on.
 */
export function sortTaskIntoSpBlock(taskId: string): Promise<string> {
  const pending = sorting.get(taskId);
  if (pending) return pending;
  const task = store.tasks[taskId];
  if (!task || task.coordinatedBy || task.superProductivity || asked.has(taskId)) {
    return Promise.resolve('');
  }
  if (!picksSpBlock(task.projectId) || !task.worktreePath) return Promise.resolve('');
  const sorted = sortTask(taskId).finally(() => sorting.delete(taskId));
  sorting.set(taskId, sorted);
  return sorted;
}

async function sortTask(taskId: string): Promise<string> {
  const task = store.tasks[taskId];
  if (!task) return '';
  const { id, projectId, worktreePath } = task;
  const prompt = (task.savedInitialPrompt ?? task.initialPrompt ?? '').trim() || task.name;
  // Placed already means the user chose: only the category is left to pick, and
  // only Unplanned tasks carry one.
  const placed = task.superProductivityPlacement;
  if (placed?.blockId || placed?.categoryTagId) return '';
  const blocks = placed ? [] : await listPlannedSpBlocks(projectId);
  const categories = [...store.superProductivityCategoryTags];
  if (!blocks || (blocks.length === 0 && categories.length === 0)) return '';
  asked.add(taskId);
  const picked = await pickSpPlacement({ id, projectId, worktreePath }, prompt, blocks, categories);
  if (!picked || !store.tasks[taskId]) return '';
  const { title, blockId, categoryTagId } = picked;
  // The task may have been linked meanwhile (the wait ran out): it stays where
  // it is, and only its category can still follow.
  const linked = store.tasks[taskId].superProductivity !== undefined;
  setStore('tasks', taskId, 'superProductivityPlacement', {
    ...(blockId && !linked ? { blockId } : {}),
    ...(categoryTagId ? { categoryTagId } : {}),
  });
  if (linked) await tagSpCategory(taskId);
  return title;
}

/** Record the New task form's choice for a task it just created. */
export function placeNewTaskInSp(taskId: string, choice: SpBlockChoice): void {
  if (!groupsByBlock() || !store.tasks[taskId]) return;
  if (choice !== 'auto') {
    setStore(
      'tasks',
      taskId,
      'superProductivityPlacement',
      choice === 'unplanned' ? {} : { blockId: choice },
    );
  }
  void sortTaskIntoSpBlock(taskId);
}

/** Tag an Unplanned task with its kind of work. */
async function tagSpCategory(taskId: string): Promise<void> {
  const link = store.tasks[taskId]?.superProductivity;
  const tagId = placementOf(taskId)?.categoryTagId;
  if (!link?.groupTaskId || link.isPlannedBlock || !tagId) return;
  const res = await callSp<null>(IPC.SuperProductivityAddTag, { taskId: link.taskId, tagId });
  if (!res.ok) {
    logWarn('super-productivity', 'Could not tag the task', { reason: res.reason });
  }
}

/** Per project: adding to its Unplanned task and finishing it take turns, so a
 *  task is never added to one that is being finished, and two tasks starting
 *  together share one. */
const unplannedQueue = new Map<string, Promise<unknown>>();

function takeUnplannedTurn<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  const turn = (unplannedQueue.get(projectId) ?? Promise.resolve()).then(run, run);
  unplannedQueue.set(projectId, turn);
  return turn;
}

async function openSpUnplanned(
  projectId: string,
  spProjectId: string | undefined,
): Promise<SpResult<string>> {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) return { ok: false, reason: 'error' };
  const tag = store.superProductivityUnplannedTag;
  const projectGroupTitle = toSpGroupTitle(project.name);
  const res = await callSp<string>(IPC.SuperProductivityOpenUnplanned, {
    title: toSpTitle(toSpUnplannedTitle(tag?.title, project.name)),
    ...(projectGroupTitle ? { projectGroupTitle } : {}),
    ...(spProjectId ? { projectId: spProjectId } : {}),
    ...(tag ? { tagId: tag.id } : {}),
    ...(project.superProductivityGroupTaskId
      ? { knownId: project.superProductivityGroupTaskId }
      : {}),
  });
  if (res.ok) {
    const idx = store.projects.findIndex((p) => p.id === projectId);
    if (idx >= 0) setStore('projects', idx, 'superProductivityGroupTaskId', res.value);
  }
  return res;
}

/** Finish the project's Unplanned task once nothing in it is open. A task
 *  added later the same day reopens it (openUnplanned). */
function finishSpUnplannedIfEmpty(projectId: string): void {
  if (!groupsByBlock()) return;
  void takeUnplannedTurn(projectId, async () => {
    const groupTaskId = store.projects.find(
      (p) => p.id === projectId,
    )?.superProductivityGroupTaskId;
    if (groupTaskId)
      await callSp<boolean>(IPC.SuperProductivityFinishIfEmpty, { taskId: groupTaskId });
  });
}

/**
 * The user moved the linked task under another parent in Super Productivity:
 * follow it there, or this app would keep planning the old one for today.
 */
function adoptSpParent(taskId: string, parentId: string | null): void {
  const task = store.tasks[taskId];
  const link = task?.superProductivity;
  if (!link || (link.groupTaskId ?? null) === parentId) return;
  setSpLink(taskId, link.taskId, link.syncedTitle, spParentGroup(task.projectId, parentId));
}

/** The link's view of a parent task: Parallel Code's own group, or the user's block. */
export function spParentGroup(
  projectId: string,
  parentId: string | null | undefined,
): SpLinkGroup | undefined {
  if (!parentId) return undefined;
  const own = store.projects.find((p) => p.id === projectId)?.superProductivityGroupTaskId;
  return { taskId: parentId, isPlannedBlock: parentId !== own };
}

/**
 * Whether what Super Productivity tracks belongs to this project's plan: one of
 * its blocks, or a subtask of one (starting a block over there starts its first
 * open subtask). The user started that block, not something else, so focusing a
 * task here moves on from it without asking.
 */
async function isInSpPlan(projectId: string, tracked: SpTaskSummary): Promise<boolean> {
  if (!groupsByBlock()) return false;
  const blockId = tracked.parentId ?? tracked.id;
  const own = store.projects.find((p) => p.id === projectId)?.superProductivityGroupTaskId;
  if (blockId === own || linkedSpTaskIds().has(blockId)) return true;
  const blocks = await listPlannedSpBlocks(projectId);
  return !!blocks?.some((b) => b.id === blockId);
}

/** Whether a block was finished, archived or deleted over there. */
async function isSpBlockOver(blockId: string): Promise<boolean> {
  const res = await callSp<SpTaskDetail>(IPC.SuperProductivityGetTask, { taskId: blockId });
  return res.ok ? res.value.isDone : res.reason === 'not_found';
}

/** Wait for a task to be sorted, but not longer than the tracking can. */
async function waitForSpBlock(taskId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SP_BLOCK_WAIT_MS);
  });
  await Promise.race([sortTaskIntoSpBlock(taskId), deadline]);
  clearTimeout(timer);
}

// ---------------------------------------------------------------------------
// Links

interface SpLinkGroup {
  taskId: string;
  /** The user's own block, which Parallel Code never takes off Today or finishes. */
  isPlannedBlock: boolean;
}

/** Super Productivity tasks that are Parallel Code work: linked ones and
 *  their group tasks. */
function linkedSpTaskIds(): Set<string> {
  const ids = new Set<string>();
  for (const task of Object.values(store.tasks)) {
    const link = task?.superProductivity;
    if (!link) continue;
    ids.add(link.taskId);
    if (link.groupTaskId) ids.add(link.groupTaskId);
  }
  return ids;
}

export function setSpLink(
  taskId: string,
  spTaskId: string,
  syncedTitle: string,
  group?: SpLinkGroup,
): void {
  if (!store.tasks[taskId]) return;
  // Every key is written, because setStore merges into an existing link.
  setStore('tasks', taskId, 'superProductivity', {
    taskId: spTaskId,
    syncedTitle,
    groupTaskId: group?.taskId,
    isPlannedBlock: group?.isPlannedBlock || undefined,
  });
}

function clearSpLink(taskId: string): void {
  if (store.tasks[taskId]) setStore('tasks', taskId, 'superProductivity', undefined);
}

const creatingLinks = new Map<string, Promise<string | null>>();

/** The linked Super Productivity task id, creating the task on first use. */
function ensureSpLink(taskId: string): Promise<string | null> {
  const existing = store.tasks[taskId]?.superProductivity;
  if (existing) return Promise.resolve(existing.taskId);
  const pending = creatingLinks.get(taskId);
  if (pending) return pending;
  const created = createSpTaskFor(taskId).finally(() => creatingLinks.delete(taskId));
  creatingLinks.set(taskId, created);
  return created;
}

async function createSpTaskFor(taskId: string): Promise<string | null> {
  const task = store.tasks[taskId];
  if (!task) return null;
  // Read when creating: the model may have named the task while its block was picked.
  const nameAtStart = task.name;
  const titleNow = () =>
    toSpTitle(store.tasks[taskId]?.name ?? nameAtStart) || 'Parallel Code task';
  const { projectId } = task;
  // A task closed while this runs is still created and completed where it was placed.
  const placedAtStart = placementOf(taskId);
  const placementNow = () => placementOf(taskId) ?? placedAtStart;
  const create = async (placement: Record<string, string>, group?: SpLinkGroup) => {
    const res = await callSp<SpTaskSummary>(IPC.SuperProductivityCreateTask, {
      title: titleNow(),
      ...placement,
    });
    // Linked if the task is still here; the id is returned either way, so a
    // completion armed while this was in flight can still mark it done.
    if (res.ok) setSpLink(taskId, res.value.id, res.value.title, group);
    return res;
  };
  // Fall back when the parent or project no longer exists over there (or the
  // parent is itself a subtask, which Super Productivity rejects).
  const canFallBack = (res: SpResult<SpTaskSummary>) =>
    !res.ok && (res.reason === 'not_found' || res.reason === 'invalid_request');

  // An agent-spawned subtask becomes a subtask of its parent's task — or,
  // when that one is grouped, its sibling: Super Productivity nests one level.
  const parentLink = task.coordinatedBy
    ? store.tasks[task.coordinatedBy]?.superProductivity
    : undefined;
  // Unplanned is looked up below instead: it may have been finished since.
  const isInUnplanned = parentLink?.groupTaskId && !parentLink.isPlannedBlock;
  if (parentLink && !(groupsByBlock() && isInUnplanned)) {
    const { groupTaskId, isPlannedBlock } = parentLink;
    const res = await create(
      { parentId: groupTaskId ?? parentLink.taskId },
      groupTaskId ? { taskId: groupTaskId, isPlannedBlock: isPlannedBlock === true } : undefined,
    );
    if (res.ok) return res.value.id;
    if (!canFallBack(res)) return null;
  }

  // Super Productivity accepts an unknown projectId and files the task nowhere
  // visible, so a mapping to a since-deleted or archived project is dropped.
  let spProjectId = store.projects.find((p) => p.id === projectId)?.superProductivityProjectId;
  if (spProjectId) {
    const spProjects = await listSpProjects();
    if (spProjects && !spProjects.some((p) => p.id === spProjectId)) spProjectId = undefined;
  }
  if (groupsByBlock()) {
    if (!placementNow()) {
      // A late answer still adds the category (sortTask).
      await waitForSpBlock(taskId);
    }
    const blockId = placementNow()?.blockId;
    if (blockId) {
      // Checked right before use: it may have been finished or moved to another day.
      const blocks = await listPlannedSpBlocks(projectId);
      if (!blocks) return null;
      if (blocks.some((b) => b.id === blockId)) {
        const res = await create({ parentId: blockId }, { taskId: blockId, isPlannedBlock: true });
        if (res.ok) return res.value.id;
        if (!canFallBack(res)) return null;
      }
    }
    const inUnplanned = await takeUnplannedTurn(projectId, async () => {
      const opened = await openSpUnplanned(projectId, spProjectId);
      if (!opened.ok) return opened;
      return create({ parentId: opened.value }, { taskId: opened.value, isPlannedBlock: false });
    });
    if (inUnplanned.ok) {
      await tagSpCategory(taskId);
      return inUnplanned.value.id;
    }
    if (!canFallBack(inUnplanned)) return null;
  } else if (store.superProductivityGrouping === 'project') {
    const groupTaskId = await ensureSpGroupTask(projectId, spProjectId);
    if (groupTaskId) {
      const res = await create(
        { parentId: groupTaskId },
        { taskId: groupTaskId, isPlannedBlock: false },
      );
      if (res.ok) return res.value.id;
      if (!canFallBack(res)) return null;
    }
  }
  if (spProjectId) {
    const res = await create({ projectId: spProjectId });
    if (res.ok) return res.value.id;
    if (!canFallBack(res)) return null;
  }

  const res = await create({});
  return res.ok ? res.value.id : null;
}

// ---------------------------------------------------------------------------
// Titles

function applyTitleSync(taskId: string, remoteTitle: string): void {
  const task = store.tasks[taskId];
  const link = task?.superProductivity;
  if (!task || !link) return;
  // Compared in the capped form Parallel Code sends, so a title over the cap
  // pulled from there isn't then pushed back shortened.
  const action = resolveSpTitleSync(
    toSpTitle(link.syncedTitle),
    toSpTitle(task.name),
    toSpTitle(remoteTitle),
  );
  switch (action.kind) {
    case 'none':
      return;
    case 'rebase':
      setStore('tasks', taskId, 'superProductivity', 'syncedTitle', action.title);
      return;
    case 'pull':
      if (!action.title) return;
      setStore('tasks', taskId, 'name', action.title);
      setStore('tasks', taskId, 'nameIsAutoGenerated', false);
      setStore('tasks', taskId, 'superProductivity', 'syncedTitle', action.title);
      return;
    case 'push':
      void pushTitle(taskId, action.title);
  }
}

async function pushTitle(taskId: string, title: string): Promise<void> {
  const spTaskId = store.tasks[taskId]?.superProductivity?.taskId;
  if (!spTaskId || !title) return;
  const res = await callSp<null>(IPC.SuperProductivityRenameTask, { taskId: spTaskId, title });
  if (res.ok && store.tasks[taskId]?.superProductivity?.taskId === spTaskId) {
    setStore('tasks', taskId, 'superProductivity', 'syncedTitle', title);
  }
}

/** Called after the user renames a task in Parallel Code. */
export function onTaskRenamed(taskId: string): void {
  const task = store.tasks[taskId];
  if (!isEnabled() || !task?.superProductivity) return;
  void pushTitle(taskId, toSpTitle(task.name));
}

async function refreshLinkedTitles(): Promise<void> {
  const byTaskId = new Map<string, string>();
  for (const task of Object.values(store.tasks)) {
    if (task?.superProductivity && !task.closingStatus && !isHiddenAgentTaskId(task.id)) {
      byTaskId.set(task.superProductivity.taskId, task.id);
    }
  }
  const ids = [...byTaskId.keys()];
  for (let start = 0; start < ids.length; start += SP_MAX_BATCH_IDS) {
    const res = await callSp<SpTaskSummary[]>(IPC.SuperProductivityGetTasks, {
      taskIds: ids.slice(start, start + SP_MAX_BATCH_IDS),
    });
    if (!res.ok) return;
    for (const spTask of res.value) {
      const taskId = byTaskId.get(spTask.id);
      if (!taskId) continue;
      adoptSpParent(taskId, spTask.parentId);
      applyTitleSync(taskId, spTask.title);
    }
  }
}

// ---------------------------------------------------------------------------
// Tracking

/** Bumped by every focus evaluation and every explicit start: an evaluation
 *  whose replies arrive after a newer one began must not act on them. */
let focusSeq = 0;
/** The task whose evaluation found Super Productivity unreachable; retried
 *  when the window regains focus. */
let retryTaskId: string | null = null;

const CONNECTION_FAILURES: ReadonlySet<string> = CONNECTION_STATES;

/** A failure the window coming back can fix; `not_configured` needs the user. */
function isRetryableFailure(reason: string): boolean {
  return CONNECTION_FAILURES.has(reason) && reason !== 'not_configured';
}

async function evaluateFocus(taskId: string): Promise<void> {
  if (!isTrackableTask(taskId)) return;
  const seq = ++focusSeq;

  const tracking = await callSp<SpTrackingState>(IPC.SuperProductivityGetTracking);
  if (!tracking.ok) {
    if (isRetryableFailure(tracking.reason)) retryTaskId = taskId;
    return;
  }
  if (retryTaskId === taskId) retryTaskId = null;

  let own: SpTaskDetail | null = null;
  let ownMissing = false;
  const link = store.tasks[taskId]?.superProductivity;
  if (link) {
    const res = await callSp<SpTaskDetail>(IPC.SuperProductivityGetTask, { taskId: link.taskId });
    if (res.ok) {
      own = res.value;
      adoptSpParent(taskId, res.value.parentId);
      applyTitleSync(taskId, res.value.title);
    } else if (
      res.reason === 'not_found' &&
      groupsByBlock() &&
      link.groupTaskId &&
      (await isSpBlockOver(link.groupTaskId))
    ) {
      // Finishing a block archives what is still open in it at the end of the
      // day. That ended the block, not this task: it goes on in a block of today.
      if (store.tasks[taskId]?.superProductivity?.taskId === link.taskId) {
        clearSpLink(taskId);
        setStore('tasks', taskId, 'superProductivityPlacement', undefined);
        asked.delete(taskId);
      }
    } else if (res.reason === 'not_found') {
      // Archived ("finish day") or deleted over there. Keep the link and ask:
      // the banner's button links a fresh task (trackTaskInSp).
      ownMissing = true;
    } else {
      if (isRetryableFailure(res.reason)) retryTaskId = taskId;
      return;
    }
  }
  const knownIds = linkedSpTaskIds();
  const tracked = tracking.value.current;
  if (tracked && !knownIds.has(tracked.id)) {
    const projectId = store.tasks[taskId]?.projectId;
    if (projectId && (await isInSpPlan(projectId, tracked))) knownIds.add(tracked.id);
  }
  // The user moved on, tracking was started explicitly, or the integration
  // was disconnected, meanwhile.
  if (store.activeTaskId !== taskId || seq !== focusSeq || !isEnabled()) return;

  const decision = decideSpFocusAction({
    tracking: tracking.value,
    ownSpTaskId: own?.id ?? null,
    ownSpTaskIsDone: own?.isDone ?? false,
    ownSpTaskMissing: ownMissing,
    linkedSpTaskIds: knownIds,
  });
  if (decision.kind === 'banner') {
    setSpBanner({ taskId, reason: decision.reason, trackingTitle: decision.trackingTitle });
    return;
  }
  if (spBanner()?.taskId === taskId) setSpBanner(null);
  // Already tracked, perhaps since before its group was taken off Today.
  if (decision.kind === 'none') await planSpGroupForToday(taskId);
  if (decision.kind !== 'track') return;
  const started = await trackTaskInSp(taskId, { onlyWhileActive: true });
  // Lost the connection while creating or starting: retry when the window comes back.
  if (!started && spConnection() !== 'connected' && isEnabled()) retryTaskId = taskId;
}

/** Tracking a subtask lists it in Today on its own unless its parent is
 *  there, so a grouped task's group is planned for today first. */
async function planSpGroupForToday(taskId: string): Promise<void> {
  const link = store.tasks[taskId]?.superProductivity;
  if (!link?.groupTaskId) return;
  await callSp<boolean>(IPC.SuperProductivityPlanForToday, {
    taskId: link.groupTaskId,
    // A block the user moved to another day stays there.
    ...(link.isPlannedBlock ? { unlessLater: true } : {}),
  });
}

/**
 * Start tracking time on this task in Super Productivity (the banner's
 * button, too). `onlyWhileActive` drops the start when the user moved on, or
 * the task started closing, while its Super Productivity task was created.
 * `keepMissing` leaves a link to a task gone over there alone instead of
 * replacing it, so focusing the task asks first (the "missing" banner).
 */
export async function trackTaskInSp(
  taskId: string,
  opts: { onlyWhileActive?: boolean; keepMissing?: boolean } = {},
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const spTaskId = await ensureSpLink(taskId);
    // Gone meanwhile (the link was never stored): nothing to track.
    if (!spTaskId || !store.tasks[taskId]) return false;
    if (opts.onlyWhileActive && (store.activeTaskId !== taskId || !isTrackableTask(taskId))) {
      return false;
    }
    await planSpGroupForToday(taskId);
    const res = await callSp<null>(IPC.SuperProductivityStartTracking, { taskId: spTaskId });
    if (res.ok) {
      // An evaluation of this task still in flight saw the state before this.
      // One for a task the user has moved on to must still run.
      if (store.activeTaskId === taskId) focusSeq++;
      if (spBanner()?.taskId === taskId) setSpBanner(null);
      return true;
    }
    // Archived or deleted over there since it was linked: link a fresh task and retry once.
    if (res.reason !== 'not_found' || opts.keepMissing) return false;
    clearSpLink(taskId);
  }
  return false;
}

/**
 * Track a task just started from Super Productivity ("Start in Parallel
 * Code"). Starting it there asked for it, so this neither waits for focus to
 * settle on it here — a slow creation never takes focus, and the user often
 * goes straight back — nor defers to other work tracked there. Another
 * device's tracking is different: the click was on this machine, so ask.
 */
export async function trackTaskStartedFromSp(taskId: string): Promise<void> {
  const spTaskId = store.tasks[taskId]?.superProductivity?.taskId;
  if (!spTaskId) return;
  const tracking = await callSp<SpTrackingState>(IPC.SuperProductivityGetTracking);
  if (!tracking.ok) return;
  // Already on it, or on one of its subtasks: starting it again would jump to its first open subtask.
  const current = tracking.value.current;
  if (current && (current.id === spTaskId || current.parentId === spTaskId)) return;
  const otherDevice = tracking.value.otherDevice;
  if (otherDevice) {
    // Don't replace the banner of the task the user is on; focusing this one asks anyway.
    const shown = spBanner();
    if (!shown || shown.taskId === taskId || store.activeTaskId === taskId) {
      setSpBanner({ taskId, reason: 'other_device', trackingTitle: otherDevice });
    }
    return;
  }
  await trackTaskInSp(taskId, { keepMissing: true });
}

export function dismissSpBanner(): void {
  setSpBanner(null);
}

// ---------------------------------------------------------------------------
// Done

function prUrlOf(task: { prUrl?: string; githubUrl?: string }): string | undefined {
  if (task.prUrl) return task.prUrl;
  return task.githubUrl && parseGitHubUrl(task.githubUrl)?.type === 'pull'
    ? task.githubUrl
    : undefined;
}

/** Completions waiting for their task to leave the store (see armSpCompletion). */
const armedCompletions = new Map<string, () => void>();

function completeSpTask(
  spTaskId: string,
  note: string | undefined,
  name: string,
  projectId: string,
): void {
  void callSp<null>(IPC.SuperProductivityCompleteTask, { taskId: spTaskId, note }).then((res) => {
    if (res.ok) finishSpUnplannedIfEmpty(projectId);
    // Gone over there, or never set up here: nothing to report.
    if (res.ok || res.reason === 'not_found' || res.reason === 'not_configured') return;
    // The task is gone here, so nothing will retry: say so.
    logWarn('super-productivity', 'Could not complete linked task', { reason: res.reason });
    showNotification(`Could not mark “${name}” done in Super Productivity`, { tone: 'error' });
  });
}

/**
 * Prepare marking the linked task done for when this task leaves Parallel
 * Code by the user's close, a merge, or a coordinator closing it. Captures
 * everything now, because the task is gone by the time it fires; fired by
 * fireSpCompletion from removeTaskFromStore, so a close that fails and is
 * retried completes only once it really happened. Removing a project closes
 * its tasks without arming this (see disarmSpCompletion), and collapsing
 * never removes a task.
 *
 * Arms whenever a link exists, even before the connection check at startup
 * has run: a link means the integration was set up. A task whose linked
 * task is still being created completes that one once it exists.
 */
export function armSpCompletion(
  taskId: string,
  input: { kind: 'merged' | 'closed'; linesAdded?: number; linesRemoved?: number },
): void {
  const task = store.tasks[taskId];
  const link = task?.superProductivity;
  const creating = link ? undefined : creatingLinks.get(taskId);
  if (!task || (!link && !creating)) return;
  const note = buildSpDoneNote({
    kind: input.kind,
    branchName: task.gitIsolation === 'worktree' ? task.branchName : undefined,
    baseBranch: task.baseBranch,
    linesAdded: input.linesAdded,
    linesRemoved: input.linesRemoved,
    prUrl: prUrlOf(task),
  });
  const { name, projectId } = task;
  armedCompletions.set(taskId, () => {
    if (link) {
      completeSpTask(link.taskId, note, name, projectId);
      return;
    }
    void creating?.then((spTaskId) => {
      if (spTaskId) completeSpTask(spTaskId, note, name, projectId);
    });
  });
}

/** Drop an armed completion: removing a project closes its tasks, and a close
 *  that failed earlier left its completion armed for a retry. */
export function disarmSpCompletion(taskId: string): void {
  armedCompletions.delete(taskId);
}

export function fireSpCompletion(taskId: string): void {
  const send = armedCompletions.get(taskId);
  armedCompletions.delete(taskId);
  asked.delete(taskId);
  if (spBanner()?.taskId === taskId) setSpBanner(null);
  send?.();
}

// ---------------------------------------------------------------------------
// Today

/** Super Productivity tasks with a Today change in flight. */
const changingToday = new Set<string>();
/** Group tasks with none of their tasks in use, as last seen, and those of
 *  them already taken off Today this session. */
let idleGroups: ReadonlySet<string> = new Set();
const groupsOffToday = new Set<string>();

interface TodayChanges {
  /** Linked tasks just set aside: [task id, Super Productivity task id]. */
  setAside: [string, string][];
  /** Linked tasks back from being set aside, and whether they were taken off. */
  restored: [string, string, boolean][];
  idleGroups: ReadonlySet<string>;
}

function setOffToday(taskId: string, spTaskId: string, offToday: boolean | undefined): void {
  if (store.tasks[taskId]?.superProductivity?.taskId !== spTaskId) return;
  setStore('tasks', taskId, 'superProductivity', 'offToday', offToday);
}

/** Whether a failure is worth no retry; retryable ones run again when the connection comes back. */
function settled(res: SpResult<boolean>): boolean {
  if (res.ok) return true;
  if (isRetryableFailure(res.reason)) return false;
  if (res.reason !== 'not_found') {
    logWarn('super-productivity', 'Could not update Today', { reason: res.reason });
  }
  return true;
}

function changeToday(spTaskId: string, channel: IPC, args: Record<string, unknown>) {
  changingToday.add(spTaskId);
  return callSp<boolean>(channel, { taskId: spTaskId, ...args }).finally(() =>
    changingToday.delete(spTaskId),
  );
}

/**
 * Keep Super Productivity's Today to what the user plans to work on: a task
 * set aside here (minimized or snoozed) leaves it, and comes back when
 * restored if Parallel Code took it off and nobody planned it since. The
 * outcome is stored on the link, so a restart doesn't undo the user's own
 * planning, and a reply that arrives after a restore is reconciled by the
 * next pass. A group task leaves Today once none of its tasks is in use; it
 * comes back when one of them is tracked (planSpGroupForToday).
 */
function syncTodayChanges(changes: TodayChanges): void {
  idleGroups = changes.idleGroups;
  for (const id of groupsOffToday) if (!idleGroups.has(id)) groupsOffToday.delete(id);
  if (spConnection() !== 'connected') return;
  for (const [taskId, spTaskId] of changes.setAside) {
    if (changingToday.has(spTaskId)) continue;
    void changeToday(spTaskId, IPC.SuperProductivityRemoveFromToday, {}).then((res) => {
      if (settled(res)) setOffToday(taskId, spTaskId, res.ok && res.value);
    });
  }
  for (const [taskId, spTaskId, wasTakenOff] of changes.restored) {
    if (changingToday.has(spTaskId)) continue;
    if (!wasTakenOff) {
      setOffToday(taskId, spTaskId, undefined);
      continue;
    }
    void changeToday(spTaskId, IPC.SuperProductivityPlanForToday, { onlyIfUnplanned: true }).then(
      (res) => {
        if (settled(res)) setOffToday(taskId, spTaskId, undefined);
      },
    );
  }
  for (const groupId of idleGroups) {
    if (groupsOffToday.has(groupId) || changingToday.has(groupId)) continue;
    void changeToday(groupId, IPC.SuperProductivityRemoveFromToday, {}).then((res) => {
      if (!settled(res)) return;
      if (idleGroups.has(groupId)) groupsOffToday.add(groupId);
      // One of its tasks came back meanwhile, maybe already tracked.
      else if (res.ok && res.value)
        void callSp<boolean>(IPC.SuperProductivityPlanForToday, { taskId: groupId });
    });
  }
}

/** What changed for Today, read reactively from the store. */
function readTodayChanges(isSetAside: (taskId: string) => boolean): TodayChanges {
  const setAside: [string, string][] = [];
  const restored: [string, string, boolean][] = [];
  const maybeIdle = new Set<string>();
  const inUse = new Set<string>();
  for (const project of store.projects) {
    if (project.superProductivityGroupTaskId) maybeIdle.add(project.superProductivityGroupTaskId);
  }
  for (const task of Object.values(store.tasks)) {
    const link = task?.superProductivity;
    if (!link || isHiddenAgentTaskId(task.id)) continue;
    // A closing task still counts for its group: it is being finished.
    const aside = !task.closingStatus && isSetAside(task.id);
    if (link.isPlannedBlock) {
      // The user planned the block for today; what is in use here doesn't change that.
      continue;
    } else if (link.groupTaskId) {
      // A grouped task has no day of its own; its group stands for it.
      (aside ? maybeIdle : inUse).add(link.groupTaskId);
    } else if (aside && link.offToday === undefined) {
      setAside.push([task.id, link.taskId]);
    } else if (!aside && !task.closingStatus && link.offToday !== undefined) {
      restored.push([task.id, link.taskId, link.offToday]);
    }
  }
  for (const id of inUse) maybeIdle.delete(id);
  return { setAside, restored, idleGroups: maybeIdle };
}

// ---------------------------------------------------------------------------
// Lifecycle

/**
 * Watch focus. A change of the active task counts once focus has rested on
 * it and the window is focused — a restore on launch or a background focus
 * change (a coordinator spawning a subtask) is not the user's attention. The
 * window check happens when the timer fires, not at the change: clicking a
 * task in a background window can reach the renderer before the window's
 * focus event does. Plain terminals are not tasks, so focusing one leaves
 * tracking on the last task.
 */
let stopActiveSync: (() => void) | null = null;

export function startSuperProductivitySync(
  windowFocused: Accessor<boolean>,
  /** Whether a task is set aside: minimized, or snoozed (which lives in
   *  background-tasks.ts, which imports from here). */
  isSetAside: (taskId: string) => boolean = (taskId) => !!store.tasks[taskId]?.collapsed,
): () => void {
  // One watcher at a time (a dev reload can start another).
  stopActiveSync?.();
  void refreshSpConnection();
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  // shortcut: in memory — a restart starts every task's count over; store it
  // per task if that ever matters.
  const focusClock = createFocusClock();
  /** A task Super Productivity doesn't have yet is only added once it had the
   *  minimum focus time, so a quick look leaves nothing behind there. */
  const needsMoreFocus = (taskId: string): boolean =>
    !store.tasks[taskId]?.superProductivity &&
    focusClock.spentMs(taskId) < store.superProductivityMinFocusMs;
  /** Whether coming back to the window resumes the count: only for a task the
   *  user picked here — focused, or clicked just before the window's focus
   *  event — not one that got focus in the background. */
  const resumesCount = (taskId: string): boolean =>
    needsMoreFocus(taskId) && (settleTimer !== undefined || focusClock.spentMs(taskId) > 0);
  /** Evaluate the active task once focus settled on it and it had the minimum
   *  focus time; only time with the window focused counts. */
  const armSettle = (taskId: string): void => {
    if (settleTimer) clearTimeout(settleTimer);
    focusClock.prune((id) => !!store.tasks[id] && !store.tasks[id].superProductivity);
    const focused = untrack(windowFocused);
    if (focused) focusClock.start(taskId);
    else focusClock.stop();
    // Unfocused, nothing counts: the short wait only catches a click that
    // reaches the renderer before the window's focus event.
    const remaining =
      focused && needsMoreFocus(taskId)
        ? store.superProductivityMinFocusMs - focusClock.spentMs(taskId)
        : 0;
    settleTimer = setTimeout(
      () => {
        settleTimer = undefined;
        if (store.activeTaskId === taskId && untrack(windowFocused)) {
          void evaluateFocus(taskId);
        }
      },
      Math.max(SP_FOCUS_SETTLE_MS, remaining),
    );
  };
  // Window focus flips often (alt-tab); each refresh is a GET per linked task.
  let titlesRefreshedAt = Number.NEGATIVE_INFINITY;
  let refreshingTitles = false;
  const refreshTitlesThrottled = () => {
    if (refreshingTitles || Date.now() - titlesRefreshedAt < TITLE_REFRESH_MIN_MS) return;
    refreshingTitles = true;
    titlesRefreshedAt = Date.now();
    void refreshLinkedTitles().finally(() => {
      refreshingTitles = false;
    });
  };

  const dispose = createRoot((disposeRoot) => {
    createEffect(
      on(
        () => store.activeTaskId,
        (taskId) => {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = undefined;
          focusClock.stop();
          // A banner belongs to the task it was raised on; its button would
          // otherwise pull tracking back to a task the user left.
          if (untrack(spBanner)?.taskId !== taskId) setSpBanner(null);
          if (!taskId || !isEnabled() || !isTrackableTask(taskId)) return;
          armSettle(taskId);
        },
        { defer: true },
      ),
    );
    createEffect(() => {
      spConnection(); // re-run when the connection comes back
      const changes = readTodayChanges(isSetAside);
      untrack(() => syncTodayChanges(changes));
    });
    createEffect(
      on(
        windowFocused,
        (focused) => {
          if (!focused) focusClock.stop();
          if (!focused || !isEnabled()) return;
          refreshTitlesThrottled();
          // Re-check a showing banner: if the conflict was resolved over there
          // (the other task stopped, the break ended), the focused task gets
          // tracked like any focused task. Likewise retry a focus that found
          // Super Productivity unreachable. A task picked here that hasn't had
          // the minimum focus time yet picks up its count again. Otherwise,
          // coming back to the window changes nothing.
          const active = store.activeTaskId;
          const bannerTask = untrack(spBanner)?.taskId;
          if (active && (bannerTask === active || retryTaskId === active)) {
            void evaluateFocus(active);
          } else if (active && isTrackableTask(active) && resumesCount(active)) {
            armSettle(active);
          }
        },
        { defer: true },
      ),
    );
    return disposeRoot;
  });

  const stop = () => {
    if (settleTimer) clearTimeout(settleTimer);
    focusSeq++; // drop evaluations still in flight
    dispose();
    if (stopActiveSync === stop) stopActiveSync = null;
  };
  stopActiveSync = stop;
  return stop;
}
