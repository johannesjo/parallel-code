/** Auto-babysit: turns Babysit on once for each PR a task opens from then on,
 *  when the user opened all of the task's PRs. Tasks Project chat created follow
 *  the choice in its menu (on by default), all others the setting (off by
 *  default). Each PR gets one try, so a stop by the user, a give-up or a refusal
 *  sticks until the task opens another PR. */
import { kanbanAgentTaskId } from '../documents/task-id';
import type { PullRequestDetails } from '../ipc/types';
import { errMessage, warn as logWarn } from '../lib/log';
import { projectChatSettingOn } from '../lib/project-chat';
import { setStore, store } from './core';
import { getPullRequestDetails } from './github';
import { isLandedTaskState } from './landing';
import { showNotification } from './notification';
import { saveState } from './persistence';
import { getPrChecks } from './pr-checks-state';
import { getPrBabysit, openTaskPrUrls, startPrBabysit } from './pr-babysit';
import { projectChatSettings } from './project-chat';
import { hasOwnPrs, taskPrs } from './task-prs';
import type { Task } from './types';

// Matches the Babysit watcher; PR checks themselves refresh every 30s.
const AUTO_BABYSIT_TICK_MS = 5_000;
// gh signed out or offline: ask again later rather than every tick.
const UNKNOWN_RETRY_MS = 2 * 60_000;

/** Reported open PRs of the task that auto-babysit has not tried yet. */
function untriedOpenPrs(task: Task): string[] {
  const tried = new Set(task.autoBabysatPrs ?? []);
  return taskPrs(task)
    .filter((pr) => {
      const checks = getPrChecks(pr.watchId);
      return checks !== undefined && !checks.merged && !tried.has(pr.url);
    })
    .map((pr) => pr.url);
}

function setTried(taskId: string, update: (tried: string[]) => string[]): void {
  // The task may have closed while gh was asked.
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'autoBabysatPrs', (prev) => update(prev ?? []));
  void saveState();
}

function markTried(taskId: string, urls: string[]): void {
  if (urls.length > 0) setTried(taskId, (tried) => [...tried, ...urls]);
}

/**
 * Turns the setting on or off. Turning it on counts PRs open now as tried, so
 * it neither wakes every agent at once nor undoes Babysit stops made before.
 */
export function setAutoBabysit(enabled: boolean): void {
  if (enabled && !store.autoBabysit) {
    for (const [taskId, task] of Object.entries(store.tasks)) {
      if (!task) continue;
      const tried = new Set(task.autoBabysatPrs ?? []);
      markTried(
        taskId,
        openTaskPrUrls(task).filter((url) => !tried.has(url)),
      );
    }
  }
  setStore('autoBabysit', enabled);
}

function createdByProjectChat(task: Task): boolean {
  return task.createdByTaskId === kanbanAgentTaskId(task.projectId);
}

/** Whether Babysit starts by itself for the task's new PRs. */
function startsByItself(task: Task): boolean {
  if (!createdByProjectChat(task)) return store.autoBabysit;
  const isOn = projectChatSettingOn(projectChatSettings(task.projectId), 'babysitTasks');
  // Its agent cannot push to a PR the task only links to, such as one it reviews.
  return isOn && hasOwnPrs(task);
}

/** Notes when each project's choice took effect: at the first start of a version
 *  that has it, and whenever it is turned on again. */
function noteBabysitSince(): void {
  store.projects.forEach((project, index) => {
    const on = projectChatSettingOn(project.projectChat, 'babysitTasks');
    if (on === (project.babysitSince !== undefined)) return;
    setStore('projects', index, 'babysitSince', on ? Date.now() : undefined);
  });
}

/** Whether the PR was open before Babysit started by itself for the task's
 *  project; undefined when GitHub does not say when it was opened. Other tasks
 *  need no date: setAutoBabysit marks the PRs open when the setting is turned on. */
function openedBefore(task: Task, pr: PullRequestDetails): boolean | undefined {
  if (!createdByProjectChat(task)) return false;
  const since = store.projects.find((p) => p.id === task.projectId)?.babysitSince;
  const openedAt = Date.parse(pr.createdAt ?? '');
  return since === undefined || Number.isNaN(openedAt) ? undefined : openedAt < since;
}

async function lookUpPr(url: string): Promise<PullRequestDetails | undefined> {
  try {
    return await getPullRequestDetails(url);
  } catch (err) {
    logWarn('pr-auto-babysit', 'PR lookup failed', { err: errMessage(err) });
    return undefined;
  }
}

/** Babysits the task when the user opened all its open PRs; asks gh again later when it cannot tell. */
async function autoStart(taskId: string, untried: string[], retryLater: (urls: string[]) => void) {
  const task = store.tasks[taskId];
  if (!task) return;
  const urls = openTaskPrUrls(task);
  const prs = await Promise.all(urls.map(lookUpPr));
  // Babysit covers all of a task's PRs and stops on one the user did not open.
  if (prs.some((pr) => pr?.authoredByViewer === false)) return markTried(taskId, untried);
  if (prs.some((pr) => pr?.authoredByViewer !== true)) return retryLater(untried);
  const old = prs.flatMap((pr, i) =>
    pr && untried.includes(urls[i]) ? [openedBefore(task, pr)] : [],
  );
  if (old.includes(undefined)) return retryLater(untried);
  markTried(taskId, untried);
  if (!old.includes(false)) return;
  const started = await startPrBabysit(taskId).catch((err: unknown) => {
    logWarn('pr-auto-babysit', 'Starting Babysit failed', { err: errMessage(err) });
    return false;
  });
  if (!started) {
    // Its own lookup failed just now; the PRs keep their one try.
    setTried(taskId, (tried) => tried.filter((url) => !untried.includes(url)));
    return retryLater(untried);
  }
  const name = store.tasks[taskId]?.name ?? 'the task';
  showNotification(
    `Babysitting “${name}”: CI failures, conflicts and trusted review comments go to its agent.`,
  );
}

/** Watches for new PRs to babysit; returns a stop function. */
export function startAutoBabysitWatcher(): () => void {
  const inFlight = new Set<string>();
  const retryAt = new Map<string, number>();
  const retryLater = (urls: string[]): void => {
    for (const url of urls) retryAt.set(url, Date.now() + UNKNOWN_RETRY_MS);
  };

  const tick = (): void => {
    noteBabysitSince();
    for (const [taskId, task] of Object.entries(store.tasks)) {
      if (!task || task.closingStatus || isLandedTaskState(task.landingState)) continue;
      if (inFlight.has(taskId) || !startsByItself(task)) continue;
      const urls = untriedOpenPrs(task).filter((url) => (retryAt.get(url) ?? 0) <= Date.now());
      if (urls.length === 0) continue;
      // Babysit on already covers them, so a later stop sticks for these PRs too.
      if (getPrBabysit(taskId)) {
        markTried(taskId, urls);
        continue;
      }
      inFlight.add(taskId);
      autoStart(taskId, urls, retryLater)
        .catch((err: unknown) => {
          logWarn('pr-auto-babysit', 'Auto-babysit failed', { err: errMessage(err) });
        })
        .finally(() => inFlight.delete(taskId));
    }
  };

  const timer = window.setInterval(tick, AUTO_BABYSIT_TICK_MS);
  tick();
  return () => clearInterval(timer);
}
