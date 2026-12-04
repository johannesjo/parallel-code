/** Auto-babysit: with the setting on, turns Babysit on once for each PR a task
 *  opens from then on, when the user opened all of the task's PRs. Each PR gets
 *  one try, so a stop by the user, a give-up or a refusal sticks until the task
 *  opens another PR. */
import { errMessage, warn as logWarn } from '../lib/log';
import { setStore, store } from './core';
import { getPullRequestDetails } from './github';
import { isLandedTaskState } from './landing';
import { showNotification } from './notification';
import { saveState } from './persistence';
import { getPrChecks } from './pr-checks-state';
import { getPrBabysit, startPrBabysit } from './pr-babysit';
import { taskPrs } from './task-prs';
import type { Task } from './types';

// Matches the Babysit watcher; PR checks themselves refresh every 30s.
const AUTO_BABYSIT_TICK_MS = 5_000;
// gh signed out or offline: ask again later rather than every tick.
const UNKNOWN_RETRY_MS = 2 * 60_000;

/** URLs of the task's PRs not known to be merged. */
function openPrUrls(task: Task): string[] {
  return taskPrs(task)
    .filter((pr) => getPrChecks(pr.watchId)?.merged !== true)
    .map((pr) => pr.url);
}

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
        openPrUrls(task).filter((url) => !tried.has(url)),
      );
    }
  }
  setStore('autoBabysit', enabled);
}

async function authoredByViewer(url: string): Promise<boolean | undefined> {
  try {
    return (await getPullRequestDetails(url)).authoredByViewer ?? undefined;
  } catch (err) {
    logWarn('pr-auto-babysit', 'PR lookup failed', { err: errMessage(err) });
    return undefined;
  }
}

/** Babysits the task when the user opened all its open PRs; asks gh again later when it cannot tell. */
async function autoStart(taskId: string, untried: string[], retryLater: (urls: string[]) => void) {
  const task = store.tasks[taskId];
  if (!task) return;
  // Babysit covers all of a task's PRs and stops on one the user did not open.
  const authored = await Promise.all(openPrUrls(task).map(authoredByViewer));
  if (authored.includes(false)) return markTried(taskId, untried);
  if (authored.includes(undefined)) return retryLater(untried);
  markTried(taskId, untried);
  const started = await startPrBabysit(taskId, { quiet: true }).catch((err: unknown) => {
    logWarn('pr-auto-babysit', 'Starting Babysit failed', { err: errMessage(err) });
    return false;
  });
  if (!started) {
    // Its own lookup failed just now; the PRs keep their one try.
    if (!store.tasks[taskId]) return;
    setTried(taskId, (tried) => tried.filter((url) => !untried.includes(url)));
    return retryLater(untried);
  }
  const name = store.tasks[taskId]?.name ?? 'the task';
  showNotification(`Babysitting “${name}”: CI failures and conflicts go to its agent.`);
}

/** Watches for new PRs to babysit while the setting is on; returns a stop function. */
export function startAutoBabysitWatcher(): () => void {
  const inFlight = new Set<string>();
  const retryAt = new Map<string, number>();
  const retryLater = (urls: string[]): void => {
    for (const url of urls) retryAt.set(url, Date.now() + UNKNOWN_RETRY_MS);
  };

  const tick = (): void => {
    if (!store.autoBabysit) return;
    for (const [taskId, task] of Object.entries(store.tasks)) {
      if (!task || task.closingStatus || isLandedTaskState(task.landingState)) continue;
      if (inFlight.has(taskId)) continue;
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
