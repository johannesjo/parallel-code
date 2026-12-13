import { Match, Show, Switch, batch, createMemo } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { parseGitHubIssueUrl } from '../../lib/kanban';
import { withViewTransition } from '../../lib/viewTransition';
import { getPrChecks, type PrBoardStatusKind } from '../../store/pr-checks-state';
import { store } from '../../store/core';
import { toggleNewTaskPanel } from '../../store/navigation';
import {
  boardSidePanelOpen,
  openBoardSidePanel,
  toggleBoardSidePanelSide,
} from '../../store/project-pages';
import { setOpenDraftAside } from '../../store/task-creation';
import { closeProjectThread } from '../../store/project-thread';
import { getTaskAttentionState, getTaskDotStatus, taskPrBoardStatus } from '../../store/taskStatus';
import type { Task } from '../../store/types';
import { hasOpenTaskPr, isPrBabysitStuck } from '../../store/pr-babysit';
import { BabysitButton } from '../BabysitButton';
import { CheckIcon, GitMergeIcon, GitPullRequestIcon, IssueOpenedIcon } from '../icons';
import { StatusDot } from '../StatusDot';
import { openTask, type CardTaskState } from './task-state';

/** The button label for a task that waits on you, by its state. */
export const ASK_ACTION: Partial<Record<CardTaskState, string>> = {
  needs_input: 'Answer',
  error: 'Show error',
  review: 'Review',
};

function prNumber(url: string): string {
  return url.match(/\/pull\/(\d+)/)?.[1] ?? '';
}

/**
 * Shows `id` in the board's side panel, moving the panel across first when
 * asked; `open` makes it the active item, `null` naming one it creates. The
 * board stays, so it never jumps to the tiled view.
 */
export function openBesideBoard(id: string | null, open: () => void, otherSide = false): void {
  // Only a panel that stays put swaps its item; opening or moving it has its own motion.
  const switching = !otherSide && boardSidePanelOpen() && store.activeTaskId !== id;
  withViewTransition(
    () =>
      batch(() => {
        // The draft holds the side panel, so it steps aside and returns on the next New Task.
        if (store.showNewTaskPanel) {
          setOpenDraftAside();
          toggleNewTaskPanel(false);
        }
        if (otherSide) toggleBoardSidePanelSide();
        // A card opened beside Plan takes the place of the task Project chat opened.
        closeProjectThread();
        openBoardSidePanel();
        open();
      }),
    switching ? ['task-switch'] : [],
  );
}

/** Opens the task in the board's side panel, moving the panel across first when asked. */
export function openBeside(task: Task, otherSide = false): void {
  openBesideBoard(task.id, () => openTask(task), otherSide);
}

/** The task's status dot, the same glyph as the title-bar pills, which the board hides. */
export function TaskGlyph(props: { taskId: string; checking?: string }) {
  return (
    <span class="task-board-glyph" aria-hidden="true">
      <StatusDot
        status={getTaskDotStatus(props.taskId)}
        taskId={props.taskId}
        size="sm"
        attention={getTaskAttentionState(props.taskId)}
        checking={props.checking}
      />
    </span>
  );
}

/** How loudly a PR state reads: colour only for what needs you now. */
function prTone(kind: PrBoardStatusKind | undefined, conflicting: boolean): string {
  if (kind === 'failed') return 'error';
  if (kind === 'ready') return 'strong';
  if (kind === 'merged') return 'subtle';
  // "Blocked" by conflicts needs the user; by review or draft it is a routine wait.
  if (kind === 'blocked' && conflicting) return 'warning';
  return 'muted';
}

/**
 * The state of the task's PR as one label, toned by urgency, with Babysit; the
 * link sits in the task's line. `watchId` names the PR it describes, see
 * `taskLeadPr`. Finish resolves a head mismatch or confirms a merge.
 */
export function TaskPr(props: {
  taskId: string;
  watchId: string;
  onFinish?: () => void;
  offerMerge?: boolean;
}) {
  const checks = () => getPrChecks(props.watchId);
  const status = createMemo(() => taskPrBoardStatus(props.taskId, props.watchId));
  const ownPrReady = () => props.watchId === props.taskId && status()?.kind === 'ready';
  const differs = () => status()?.headMismatch;
  const kind = () => status()?.kind;
  // A stalled Babysit is why a failing PR, CI or conflict, is back in Needs you, so say so.
  const label = () => {
    const text = status()?.label ?? 'Pull request open';
    return checks()?.overall === 'failure' && isPrBabysitStuck(props.taskId)
      ? `${text} · Babysit stuck`
      : text;
  };
  return (
    <div class="task-board-ask" classList={{ 'pr-head-mismatch': differs() }}>
      <span
        class={`task-board-status ${prTone(kind(), checks()?.mergeable === 'CONFLICTING')}`}
        title={label()}
      >
        <Switch>
          <Match when={kind() === 'ready'}>
            <span class="task-board-ok">
              <CheckIcon size={12} />
            </span>
          </Match>
          <Match when={kind() === 'merged'}>
            <GitMergeIcon size={12} />
          </Match>
        </Switch>
        <span class="task-board-status-text">
          {label()}
          {/* The title glyph is easy to miss; stepping dots make the label itself read as in progress. */}
          <Show when={kind() === 'running'}>
            <span class="task-board-dots" aria-hidden="true">
              <span>.</span>
              <span>.</span>
              <span>.</span>
            </span>
          </Show>
        </span>
      </span>
      <span class="task-board-actions">
        <Show when={hasOpenTaskPr(props.taskId)}>
          <BabysitButton taskId={props.taskId} class="task-board-chip" />
        </Show>
        {/* Finish merges the task's own PR only. */}
        <Show when={((ownPrReady() && props.offerMerge) || differs()) && props.onFinish}>
          {(finish) => (
            <button
              type="button"
              class="task-board-chip"
              title={
                differs()
                  ? 'CI passed on a different commit from the local branch'
                  : 'CI passed — open Finish to merge'
              }
              onClick={() => finish()()}
            >
              <Show when={!differs()}>
                <GitMergeIcon size={11} />
              </Show>
              {differs() ? 'Open Finish' : 'Merge'}
            </button>
          )}
        </Show>
      </span>
    </div>
  );
}

/** A neutral badge that opens a GitHub link in the browser. */
function LinkBadge(props: { url: string; kind: 'issue' | 'pr'; text: string }) {
  const noun = () => (props.kind === 'pr' ? 'pull request' : 'issue');
  return (
    <button
      type="button"
      class="task-board-chip task-board-link"
      title={`Open ${noun()} ${props.text}`}
      aria-label={`Open ${noun()} ${props.text}`}
      onClick={() => void invoke(IPC.ShellOpenExternal, { url: props.url })}
    >
      <Show when={props.kind === 'pr'} fallback={<IssueOpenedIcon size={11} />}>
        <GitPullRequestIcon size={11} />
      </Show>
      {props.text}
    </button>
  );
}

/**
 * A task's activity line with its issue and PR badges at the right end. The
 * issue shows only for a GitHub issue URL; a PR checkout's source is its PR.
 */
export function TaskLine(props: {
  text: string;
  classList: Record<string, boolean>;
  prUrl?: string;
  issueUrl?: string;
}) {
  const issue = () => {
    const parsed = props.issueUrl ? parseGitHubIssueUrl(props.issueUrl) : null;
    return parsed?.kind === 'issue' ? parsed : null;
  };
  // A URL without a number (not a GitHub PR) still gets a link.
  const prText = (url: string) => (prNumber(url) ? `#${prNumber(url)}` : 'PR');
  return (
    <div class="task-board-line">
      {/* Always rendered so a task starting or stopping never changes the card's height. */}
      <p class="task-board-activity" classList={props.classList} title={props.text}>
        {props.text || ' '}
      </p>
      <Show when={issue() || props.prUrl}>
        <span class="task-board-links">
          <Show when={issue()}>
            {(i) => <LinkBadge url={props.issueUrl ?? ''} kind="issue" text={`#${i().number}`} />}
          </Show>
          <Show when={props.prUrl}>
            {(url) => <LinkBadge url={url()} kind="pr" text={prText(url())} />}
          </Show>
        </span>
      </Show>
    </div>
  );
}

/** What the task waits for, and the button that goes there. */
export function AskRow(props: {
  label: string;
  action: string;
  onAct: () => void;
  /** A routine next step rather than something waiting on you: the label stays plain. */
  quiet?: boolean;
}) {
  return (
    <div class="task-board-ask" classList={{ quiet: props.quiet }}>
      <span class="task-board-ask-label">{props.label}</span>
      <button type="button" class="task-board-act" onClick={() => props.onAct()}>
        {props.action}
      </button>
    </div>
  );
}
