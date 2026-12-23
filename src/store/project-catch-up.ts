import { createEffect, createMemo, createSignal, mapArray, on, type Accessor } from 'solid-js';
import { VERIFY_CHECK_ID } from '../../electron/shared/checks';
import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { cardTaskState } from '../components/board/task-state';
import type { VerificationRun } from '../ipc/types';
import { diffFingerprint } from '../lib/diff-excerpt';
import { plainMarkdownText } from '../lib/plain-markdown';
import { questionPassage, replyExcerpt, replyQuestion } from '../lib/project-chat-outbox';
import { isFailedRunStatus, isQueuedRun, isVerificationStale } from '../lib/verification-run';
import { isAgentChat, leadChatState } from './agent-chat';
import { turnAgentReply } from './agent-message';
import { agentThreads } from './agent-threads';
import { getAgentHookStatus, getTaskAgentHookStatus } from './agentHookStatus';
import { getTaskChecks } from './check-suite-state';
import { setStore, store } from './core';
import { projectChatDecision } from './project-chat-decision';
import { getPrChecks, type PrChecksState } from './pr-checks-state';
import { isLandedTaskState } from './landing';
import { gaveUpOnFeedback, isBabysitFixing, landingLine } from './pr-landing';
import { taskPrs, taskPrsReady } from './task-prs';
import { taskWrapUp } from './task-wrap-up';
import {
  getTaskOpenQuestion,
  isTaskGitStatusFresh,
  isTaskWorking,
  worktreeDiffersFromPr,
} from './taskStatus';
import type { Project, Task } from './types';

type Visit = NonNullable<Project['projectChatVisit']>;
type Marker = Visit[number];

export const threadGroups = [
  'Decisions',
  'Failed',
  'Ready for review',
  'Landing',
  'Working',
  'Idle',
] as const;
type Group = (typeof threadGroups)[number];

const fingerprint = (values: unknown) => diffFingerprint(JSON.stringify(values));

// The watcher counts skipped/neutral jobs toward passing and cancellations
// toward failing. Show what actually ran, keeping the failing names first.
function ciSummary(checks: PrChecksState): string {
  const skipped = checks.checks.filter((c) => c.bucket === 'skipping').length;
  const cancelled = checks.checks.filter((c) => c.bucket === 'cancel').length;
  const failed = checks.failing - cancelled;
  const passed = checks.passing - skipped;
  const names = (bucket: 'fail' | 'cancel') => {
    const jobs = checks.checks
      .filter((c) => c.bucket === bucket)
      .map((c) => c.name)
      .sort();
    return jobs.length ? ` (${replyExcerpt(jobs.join(', '), 64)})` : '';
  };
  const parts: string[] = [];
  if (failed > 0) parts.push(`${failed} failed${names('fail')}`);
  if (cancelled) parts.push(`${cancelled} cancelled${names('cancel')}`);
  if (!parts.length && checks.overall === 'failure') parts.push('failed');
  if (checks.pending) parts.push(`${checks.pending} pending`);
  else if (checks.overall === 'pending') parts.push('pending');
  if (passed > 0) parts.push(`${passed} passed`);
  if (skipped) parts.push(`${skipped} skipped or neutral`);
  return parts.join(', ') || 'no results';
}

/** What ran on the task and how it ended. A check that did not run is no news. */
function evidence(task: Task, head: string | undefined) {
  const runs = new Map<string, { name: string; run: VerificationRun }>();
  for (const run of task.evidence?.checks ?? []) runs.set(run.checkId, { name: run.name, run });
  const verify = task.verificationRun;
  // Finish also records the verify command in its suite. Keep the latest run once.
  const previous = runs.get(VERIFY_CHECK_ID)?.run;
  if (verify && (!previous || previous.startedAt <= verify.startedAt)) {
    runs.set(VERIFY_CHECK_ID, { name: 'Verify', run: verify });
  }
  const lines: string[] = [];
  const failures: string[] = [];
  const passed = new Set<string>();
  const reportedAt = task.completion?.completedAt;
  const dirty = store.taskGitStatus[task.id]?.has_uncommitted_changes;
  for (const [id, { run, name }] of runs) {
    const stale = isVerificationStale(run, head);
    const status = isQueuedRun(run) ? 'queued' : run.status.replace('_', ' ');
    const caveat = stale
      ? 'outdated'
      : run.dirty || dirty
        ? 'uncommitted changes'
        : !head || !run.headSha
          ? 'commit unknown'
          : '';
    const failed = isFailedRunStatus(run.status) && !stale;
    const coversReport =
      !reportedAt || (run.finishedAt && Date.parse(run.finishedAt) >= Date.parse(reportedAt));
    if (run.status === 'passed' && !caveat && coversReport) passed.add(run.command.trim());
    const label = replyExcerpt(id === VERIFY_CHECK_ID ? run.command : name, 56);
    (failed ? failures : lines).push(`${label} ${status}${caveat ? ' (' + caveat + ')' : ''}`);
  }
  for (const check of task.evidence?.skipped ?? []) {
    if (!runs.has(check.checkId)) lines.push(`${check.name} skipped`);
  }
  // A check that never ran says nothing about this task. One edited since its run does.
  for (const check of getTaskChecks(task.id)) {
    const ran = runs.get(check.id)?.run;
    if (
      ran &&
      ran.command !== check.command &&
      !task.evidence?.skipped.some((s) => s.checkId === check.id)
    )
      lines.push(`${check.name} changed since its last run`);
  }
  const ci: Record<string, string> = {};
  let merged = false;
  for (const { watchId, repo } of taskPrs(task)) {
    const checks = getPrChecks(watchId);
    if (!checks) continue;
    const watch = diffFingerprint(watchId);
    const prefix = repo ? repo + ' ' : '';
    // The watcher clears the check counts on merge, even after a green run.
    if (checks.merged) {
      merged = true;
      ci[watch] = fingerprint(['merged', checks.headSha]);
      lines.push(prefix + 'PR merged');
      continue;
    }
    ci[watch] = fingerprint([
      checks.headSha,
      checks.overall,
      checks.passing,
      checks.pending,
      checks.failing,
      checks.checks.map(({ name, bucket }) => JSON.stringify([name, bucket])).sort(),
    ]);
    // A nested repository has an independent history.
    const outdated = watchId === task.id && worktreeDiffersFromPr(task.id);
    const broken = checks.failing > 0 || checks.overall === 'failure';
    // Babysit has them fixed; they are the user's once it cannot.
    (broken && !outdated && !isBabysitFixing(task) ? failures : lines).push(
      `${prefix}CI ${ciSummary(checks)}${outdated ? ' (different commit)' : ''}`,
    );
  }
  const reported = task.completion?.result?.verification?.checks ?? task.verification?.checks ?? [];
  const source = task.completion?.sourceCommit;
  const older = source && head && source !== head;
  for (const check of reported) {
    // A pass on this commit only settles the command that actually ran.
    if (passed.has(check.command.trim())) continue;
    const failed = check.result === 'failed' && !older;
    (failed ? failures : lines).push(
      `Agent reported ${check.name} ${check.result}${older ? ' (older commit)' : ''}`,
    );
  }
  return {
    failed: failures.length > 0,
    done: merged && taskWrapUp(task).done,
    failures: failures.join(' · '),
    text: [...failures, ...lines].join(' · '),
    ci: Object.keys(ci).length ? ci : undefined,
    key: fingerprint([
      [...runs].map(([id, { run }]) => [
        id,
        run.command,
        run.status,
        run.startedAt,
        run.finishedAt,
      ]),
      task.evidence?.skipped,
      reported,
    ]),
  };
}

/** The agent an answer goes to. */
export interface AwaitedAnswer {
  agentId: string;
  /** What it asked, if only its reply ended in a question; else it waits on its screen or chat. */
  question?: string;
  /** The question follows code too long to show with it, so it is answered in the task. */
  codeLeftOut?: boolean;
  approval?: boolean;
}

/** A terminal agent that exited takes no reply; a chat starts again with the next message. */
function takesReply(task: Task, agentId: string): boolean {
  return store.agents[agentId]?.status === 'running' || isAgentChat(task, agentId);
}

function threadUpdate(task: Task, ownChat: boolean) {
  const state = cardTaskState(task);
  const flag = ownChat && projectChatDecision(task.id);
  const ask = getTaskOpenQuestion(task.id);
  const request = ask && store.agents[ask.agentId]?.chatState?.requests.at(-1);
  const hook = ask ? getAgentHookStatus(ask.agentId) : getTaskAgentHookStatus(task.id);
  const git = isTaskGitStatusFresh(task.id) ? store.taskGitStatus[task.id] : undefined;
  const head = git?.head_sha ?? undefined;
  const checks = ownChat ? undefined : evidence(task, head);
  const finish = task.finishRequest;
  const working = state === 'active' || isTaskWorking(task.id);
  const gaveUp = gaveUpOnFeedback(task);
  let group: Group = 'Idle';
  let detail = '';
  let question = '';
  // What moves the PR on, once nothing else says where the task belongs.
  let landing = '';
  let answer: AwaitedAnswer | undefined;
  // An approval names a command, which has to read exactly as it would run.
  let verbatim = false;
  let event: string | undefined;
  if (flag || ask || state === 'needs_input') {
    group = 'Decisions';
    detail =
      (flag && flag.question) ||
      request?.questions?.[0]?.question ||
      request?.text ||
      hook?.detail ||
      'Needs input';
    if (request?.kind === 'approval' || hook?.prompt === 'permission') {
      detail = 'Approval requested · ' + detail;
      verbatim = true;
    }
    // Not a shell's question: a reply would run there as a command.
    if (ask && !ownChat && task.agentIds.includes(ask.agentId))
      answer = { agentId: ask.agentId, approval: verbatim };
    // A resumed native session can replay the same approval with a fresh id and time.
    const asking = request
      ? [request.details, request.questions, task.promptHistory?.at(-1)?.sentAt]
      : flag
        ? flag.since
        : ask?.since;
    event = fingerprint([group, asking, detail]);
  } else if (state === 'error' || task.reviewStatus?.state === 'failed') {
    group = 'Failed';
    detail =
      task.reviewStatus?.state === 'failed'
        ? task.reviewStatus.message
        : leadChatState(task)?.error || hook?.detail || 'Agent failed';
    event = fingerprint([group, detail, hook?.updatedAt]);
  } else if (working) {
    group = task.prBabysit ? 'Landing' : 'Working';
    if (!ownChat) event = 'working';
  } else {
    const said = ownChat ? undefined : turnAgentReply(task);
    const reply = said?.texts[0];
    if (reply) {
      event = fingerprint([reply, task.promptHistory?.at(-1)?.sentAt]);
      question = replyQuestion(reply, 140, plainMarkdownText);
    }
    if (said && reply && question) {
      group = 'Decisions';
      if (takesReply(task, said.agentId)) {
        const passage = questionPassage(reply, 600);
        answer = {
          agentId: said.agentId,
          question: passage.text,
          codeLeftOut: passage.codeLeftOut,
        };
      }
    } else if (checks?.failed) {
      // The reply may predate the failure. Lead with the actual check instead.
      group = 'Failed';
    } else if (gaveUp) {
      group = 'Failed';
      detail = 'Babysit stopped: reviewers still ask for changes';
    } else if (!checks?.done) {
      landing = landingLine(task);
      if (landing) group = 'Landing';
      else if (
        state === 'review' ||
        (git?.has_committed_changes && !git.has_uncommitted_changes) ||
        (finish && finish.headSha === head) ||
        taskPrsReady(task)
      )
        group = 'Ready for review';
      detail =
        reply ||
        task.completion?.result?.summary ||
        (finish && (!head || finish.headSha === head) ? 'Finish requested' : '');
    }
  }
  const marker: Marker = {
    id: task.id,
    head,
    event,
    ci: checks?.ci,
    result: fingerprint([
      task.needsReview,
      task.signalDoneReceived,
      task.signalDoneAt,
      task.completion?.id,
      task.landingState,
      finish?.requestedAt,
      checks?.key,
      // Only when set, so an update does not make every saved thread look changed.
      ...(gaveUp ? ['gave up'] : []),
    ]),
  };
  return {
    task,
    marker,
    group,
    detail: question || replyExcerpt(verbatim ? detail : plainMarkdownText(detail), 140),
    landing,
    // The agent of a landed task takes no more input.
    answer: isLandedTaskState(task.landingState) ? undefined : answer,
    checks: checks?.text,
    failures: checks?.failures,
    done: checks?.done,
    ownChat,
  };
}

export type ThreadUpdate = ReturnType<typeof threadUpdate>;

/** A stable accessor per task, so unrelated hooks and Git polls keep keyboard focus. */
export function createThreadUpdates(tasks: Accessor<Task[]>, chatId?: string) {
  return mapArray(tasks, (task) => {
    const update = createMemo(() => threadUpdate(task, task.id === chatId), undefined, {
      equals: (a, b) =>
        a.group === b.group &&
        a.done === b.done &&
        a.detail === b.detail &&
        a.landing === b.landing &&
        a.checks === b.checks &&
        a.failures === b.failures &&
        a.answer?.agentId === b.answer?.agentId &&
        a.answer?.question === b.answer?.question &&
        a.answer?.codeLeftOut === b.answer?.codeLeftOut &&
        a.answer?.approval === b.answer?.approval &&
        JSON.stringify(a.marker) === JSON.stringify(b.marker),
    });
    return update;
  });
}

/** Whether the agent works, under Working or, with Babysit on, under Landing. */
export function isWorking(row: ThreadUpdate): boolean {
  return row.group === 'Working' || row.marker.event === 'working';
}

function changed(before: Marker | undefined, row: ThreadUpdate): boolean {
  const now = row.marker;
  if (row.ownChat) return !!now.event && before?.event !== now.event;
  return (
    !before ||
    before.result !== now.result ||
    (now.event !== 'working' &&
      (!!now.event ||
        (before.event === 'working' &&
          (row.group === 'Ready for review' || row.group === 'Landing'))) &&
      now.event !== before.event)
  );
}

/** Compare once on return. Keep the saved baseline current while the user is
 * here, without calling changes they watched happen part of their absence. */
export function createProjectCatchUp(projectId: string, focused: Accessor<boolean>) {
  const chatId = kanbanAgentTaskId(projectId);
  const threads = createMemo(() =>
    agentThreads(chatId).filter(
      (task) =>
        task.projectId === projectId && !task.closingStatus && coordinatorFollows(chatId, task),
    ),
  );
  const rows = createThreadUpdates(() => {
    const chat = store.tasks[chatId];
    return chat ? [chat, ...threads()] : threads();
  }, chatId);
  const [updates, setUpdates] = createSignal<ThreadUpdate[]>([]);
  createEffect(
    on(focused, (visible, wasVisible) => {
      if (!visible) return;
      const visit = store.projects.find((p) => p.id === projectId)?.projectChatVisit;
      const previous = new Map(visit?.map((marker) => [marker.id, marker]));
      const readHeads = new Set<string>();
      const pendingChecks = new Set<string>();
      const focusedAt = Date.now();
      const refreshingChecks = new Set<string>();
      let shown = new Map<string, ThreadUpdate>();
      let saved = JSON.stringify(visit);
      let entering = true;
      createEffect(() => {
        const next: Visit = [];
        const remaining = new Map<string, ThreadUpdate>();
        for (const read of rows()) {
          const row = read();
          const { id } = row.marker;
          // A refresh retains the cached commit for display until Git answers.
          const head = store.taskGitStatus[id]?.refreshing ? undefined : row.marker.head;
          const before = previous.get(id);
          // Git and each PR watcher can reconnect separately. Compare the
          // first read only, but retain the latest good value through outages.
          const moved = head && !readHeads.has(id) && before?.head && head !== before.head;
          if (head) readHeads.add(id);
          // A known PR might never have reported before we left. Also wait
          // for saved watchers that have not yet been rediscovered on restart.
          if (entering && before) {
            for (const watch of Object.keys(before.ci ?? {})) pendingChecks.add(watch);
            for (const { watchId } of taskPrs(row.task)) {
              const watch = diffFingerprint(watchId);
              pendingChecks.add(watch);
              // On refocus the main process polls checks at least 30s old.
              // Unchanged polls are silent, so only allow the gh timeout
              // for a changed result (electron/ipc/pr-checks.ts).
              const cached = getPrChecks(watchId);
              if (
                wasVisible === false &&
                cached &&
                focusedAt - Date.parse(cached.checkedAt) >= 30_000 &&
                before.ci?.[watch] === row.marker.ci?.[watch]
              )
                refreshingChecks.add(watch);
            }
          }
          let ciChanged = false;
          for (const [watch, value] of Object.entries(row.marker.ci ?? {})) {
            const first = pendingChecks.delete(watch);
            if (before?.ci?.[watch] === value) continue;
            if (first || (refreshingChecks.delete(watch) && Date.now() - focusedAt <= 15_000))
              ciChanged = true;
          }
          const nextMarker = {
            ...row.marker,
            head: head ?? before?.head,
            ci: before?.ci ? { ...before.ci, ...row.marker.ci } : row.marker.ci,
          };
          previous.set(id, nextMarker);
          next.push(nextMarker);
          const first = shown.get(id);
          if (
            (entering && visit && changed(before, row)) ||
            ((moved || ciChanged) && !row.ownChat)
          ) {
            const fallback = moved
              ? 'New commits'
              : !before
                ? 'New thread'
                : before.event === 'working' && !isWorking(row)
                  ? 'Turn finished'
                  : 'Task updated';
            const explain = !row.detail && (moved || row.group === 'Idle' || isWorking(row));
            remaining.set(id, explain ? { ...row, detail: fallback } : row);
          } else if (
            first &&
            (row.marker.event === first.marker.event ||
              isWorking(first) ||
              (!first.marker.event && isWorking(row))) &&
            (row.group === first.group || row.marker.result === first.marker.result)
          ) {
            // Restarting agents can briefly look busy. Keep the same result
            // through startup and late Git/CI reads, retiring resolved prompts.
            remaining.set(id, first.marker === row.marker ? first : row);
          }
        }
        entering = false;
        shown = remaining;
        setUpdates([...shown.values()]);
        const key = JSON.stringify(next);
        if (saved === key) return;
        saved = key;
        setStore('projects', (p) => p.id === projectId, { projectChatVisit: next });
      });
    }),
  );
  const reviewThreads = () =>
    rows().flatMap((read) => {
      const row = read();
      return row.ownChat || row.done ? [] : [row.task];
    });
  return { reviewThreads, rows, updates };
}
