import { For, Show, createMemo, createSignal } from 'solid-js';
import { formatRelativeAge } from '../lib/relativeAge';
import { store } from '../store/core';
import { setTaskProjectFilter } from '../store/navigation';
import { openWaitingProjectChat } from '../store/project-chat';
import {
  computeNeedsYou,
  jumpToWaitingTask,
  type AttentionEntry,
} from '../store/sidebar-attention';
import { matchesTaskProjectFilter } from '../store/task-project-filter';
import { DelegationReviewDialog } from './DelegationReviewDialog';
import { canPeekTask, openPromptPeek } from './PromptPeek';
import { createTaskContextMenu } from './task-context-menu';

/** Entries shown before "Show N more": the list below them must keep its room. */
const SHOWN = 3;

const isChat = (entry: AttentionEntry) =>
  entry.kind === 'chat_question' || entry.kind === 'chat_failed';

/**
 * A self-landed result opens independently of task panels, including collapsed
 * tasks. Unmerged children open their task, where Finish reviews and merges them.
 */
function opensReview(entry: AttentionEntry): boolean {
  return (
    entry.kind === 'review' && store.tasks[entry.taskId]?.landingState === 'landed_pending_review'
  );
}

/** Two lines: what waits, then why and since when. The rest is in the tooltip. */
function AttentionRow(props: {
  entry: AttentionEntry;
  nowMs: number;
  /** With the row as anchor, a question opens the peek beside it instead of the task. */
  onOpen: (anchor?: HTMLElement) => void;
}) {
  const task = () => store.tasks[props.entry.taskId];
  const project = () => store.projects.find((p) => p.id === task()?.projectId);
  const name = () =>
    isChat(props.entry) ? `Project chat · ${project()?.name ?? ''}` : (task()?.name ?? '');
  const resume = () => task()?.collapsed && !opensReview(props.entry);
  /** What the chat asks, or which agent of several does; one alone needs no naming. */
  const asked = () =>
    props.entry.kind === 'chat_question' ||
    (props.entry.kind === 'question' && (task()?.agentIds.length ?? 0) > 1)
      ? props.entry.detail
      : undefined;
  // The row already frames these as news; the prefix lives in the tooltip so
  // two changes still fit a narrow sidebar.
  const changesLine = () => props.entry.changes.join(' · ');
  // Finish needs the task's panel, so it opens the task the way a click on this row does.
  const menu = createTaskContextMenu({ task: () => task(), open: () => props.onOpen() });
  return (
    <Show when={task()}>
      <button
        type="button"
        class="sidebar-attention-row"
        data-attention-task={props.entry.taskId}
        title={[
          name(),
          !isChat(props.entry) && project()?.name,
          props.entry.label,
          props.entry.detail,
          changesLine() && 'Since you looked: ' + changesLine(),
        ]
          .filter(Boolean)
          .join(' — ')}
        onClick={(event) => props.onOpen(event.currentTarget)}
        onContextMenu={(event) => {
          // A chat is not a task: nothing in that menu applies to it.
          if (isChat(props.entry)) event.preventDefault();
          else menu.onContextMenu(event);
        }}
      >
        <span class="sidebar-attention-name">{name()}</span>
        <span class="sidebar-attention-reason">
          <span class="sidebar-attention-label">
            {props.entry.label}
            <Show when={asked()}> · {asked()}</Show>
            {/* Evidence, not urgency: what happened to the result since the last look. */}
            <Show when={props.entry.kind === 'review' && changesLine()}>
              {' · '}
              <span data-testid="attention-changes">{changesLine()}</span>
            </Show>
            <Show when={resume()}> · Resume and open</Show>
          </span>
          <Show when={props.entry.since}>
            {(since) => (
              <span class="sidebar-attention-age">{formatRelativeAge(since(), props.nowMs)}</span>
            )}
          </Show>
        </span>
      </button>
      {/* Beside the row, not inside it: a button cannot hold the menu's controls. */}
      <menu.Menu />
    </Show>
  );
}

/** Opens what waits on the user; render `ReviewDialog` once beside whatever calls `open`. */
export function createWaitingOpener() {
  const [reviewTaskId, setReviewTaskId] = createSignal<string>();
  const reviewTask = () => {
    const id = reviewTaskId();
    return id ? store.tasks[id] : undefined;
  };
  return {
    /** With an anchor, a question opens the peek beside it instead of the task. */
    open(entry: AttentionEntry, anchor?: HTMLElement): void {
      if (isChat(entry)) openWaitingProjectChat(store.tasks[entry.taskId]?.projectId ?? '');
      else if (opensReview(entry)) setReviewTaskId(entry.taskId);
      else if (anchor && entry.kind === 'question' && canPeekTask(entry.taskId))
        openPromptPeek(entry.taskId, anchor);
      else jumpToWaitingTask(entry.taskId, entry.panel);
    },
    ReviewDialog: () => (
      <Show when={reviewTask()}>
        {(task) => (
          <DelegationReviewDialog
            task={task()}
            open={true}
            onClose={() => setReviewTaskId(undefined)}
          />
        )}
      </Show>
    ),
  };
}

/**
 * Needs you: what waits on the user, the longest wait first, at the same place above the
 * sidebar's footer however long the tree is.
 */
export function AttentionTray(props: { nowMs: number }) {
  const all = createMemo(() => computeNeedsYou());
  const entries = createMemo(() => all().filter((entry) => matchesTaskProjectFilter(entry.taskId)));
  const elsewhere = () => all().length - entries().length;
  const [expanded, setExpanded] = createSignal(false);
  const hidden = () => entries().length - SHOWN;
  const shown = () => (expanded() ? entries() : entries().slice(0, SHOWN));
  const waiting = createWaitingOpener();
  function open(entry: AttentionEntry, anchor?: HTMLElement) {
    // A removed/resolved action must not revive a task from a stale click.
    if (entries().some((current) => current.key === entry.key)) waiting.open(entry, anchor);
  }
  return (
    <>
      <Show when={store.sidebarNeedsInputFirst && all().length > 0}>
        <section class="sidebar-attention-tray" aria-label="Needs you">
          <h2>Needs you{entries().length > SHOWN ? ` (${entries().length})` : ''}</h2>
          <For each={shown().map((entry) => entry.key)}>
            {(key) => (
              <Show when={entries().find((entry) => entry.key === key)}>
                {(entry) => (
                  <AttentionRow
                    entry={entry()}
                    nowMs={props.nowMs}
                    onOpen={(anchor) => open(entry(), anchor)}
                  />
                )}
              </Show>
            )}
          </For>
          <Show when={hidden() > 0}>
            <button
              type="button"
              class="sidebar-attention-more"
              aria-expanded={expanded()}
              onClick={() => setExpanded(!expanded())}
            >
              {expanded() ? 'Show fewer' : `Show ${hidden()} more`}
            </button>
          </Show>
          <Show when={elsewhere() > 0}>
            <button
              type="button"
              class="sidebar-attention-more"
              title="Show all projects"
              onClick={() => setTaskProjectFilter(null)}
            >
              {elsewhere()} {entries().length > 0 ? 'more in' : 'in'} other projects
            </button>
          </Show>
        </section>
      </Show>
      <waiting.ReviewDialog />
    </>
  );
}
