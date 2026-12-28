// A project's open tasks and everything of its Project chat that is not the conversation, once:
// what needs the user, finished work, what the chat proposes, and what runs or waits in line.
// The project page shows it as Open tasks; Plan and the Board's panel unfold it over the chat.

import './library.css';
import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, createEffect, createMemo, on, onCleanup, type JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { kanbanAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { formatRelativeAge } from '../lib/relativeAge';
import { isAgentChat } from '../store/agent-chat';
import { openProjectTasks, openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { createThreadUpdates, type ThreadUpdate } from '../store/project-catch-up';
import { chatNeedsUser, dismissFailedLaunch, failedLaunches } from '../store/project-chat-needs';
import { openProjectChat } from '../store/project-chat';
import { openProjectTab } from '../store/project-tab';
import { projectThreadId, threadReplacesPage, threadsOpenHere } from '../store/project-thread-view';
import { scheduleProposals } from '../store/schedule-proposals';
import { taskProposals } from '../store/task-proposals';
import { queuedTasks, queueFailure } from '../store/task-queue';
import { threadNews } from '../store/thread-news';
import { closeThreadSheet } from '../store/thread-sheet';
import { threadSections, type ThreadSection } from '../store/thread-sections';
import type { Task } from '../store/types';
import { activityLine, boardNow, useBoardClock } from '../store/task-state';
import { TaskGlyph } from './board/TaskStatus';
import { createHeldRows } from './held-rows';
import { ChevronDownIcon, ChevronRightIcon, StopIcon } from './icons';
import type { ProjectMemory } from './MemoryPanel';
import { taskPrUrl } from '../store/task-prs';
import { ReviewOrder } from './ProjectCatchUp';
import { MemoryProposalCards, MemoryReadError, memoryProposals } from './ProjectMemoryCards';
import { ScheduleProposalCards } from './ProjectScheduleCards';
import { QueuedTasks, UnstartedTask } from './QueuedTasks';
import { TaskProposalCards } from './TaskSuggestionCards';
import { ThreadAnswer } from './ThreadAnswer';
import { ThreadFinish } from './ThreadFinish';
import { createListHold, guardThreadList } from './thread-list-guard';
import { threadRowLine } from '../store/thread-line';
import { createOpenRequests, createThreadLayout } from './thread-list-layout';

/** `#599` for a GitHub pull request link, else nothing. */
function prNumber(task: Task): string | undefined {
  const match = /\/pull\/(\d+)/.exec(taskPrUrl(task) ?? '');
  return match ? `#${match[1]}` : undefined;
}

export function ProjectThreadList(props: {
  projectId: string;
  memory: ProjectMemory;
  /** Whether the list is on screen: a terminal agent's question is only read then. */
  watching: boolean;
}) {
  onCleanup(useBoardClock());
  const chatId = () => kanbanAgentTaskId(props.projectId);
  const tasks = createMemo(() => openProjectTasks(props.projectId));
  // Keep the row and its focus while a different thread changes groups.
  const rows = createThreadUpdates(() => tasks());
  const hold = createListHold();
  const layout = createThreadLayout(rows, hold.held);
  const requests = createOpenRequests(() =>
    layout.rows('Needs you').flatMap((row) => (row().answer ? [row().task.id] : [])),
  );
  const news = () => threadNews(props.projectId);
  const changedReviews = createMemo(() =>
    layout
      .rows('Ready for review')
      .flatMap((row) => (news().has(row().task.id) ? [row().task] : [])),
  );
  const unmerged = createMemo(() => rows().flatMap((row) => (row().done ? [] : [row().task])));
  const queue = createHeldRows(
    () => queuedTasks(chatId()).filter((task) => !queueFailure(task.id)),
    hold.held,
  );
  const unstarted = () => queuedTasks(chatId()).filter((task) => queueFailure(task.id));
  /** What stands in a group besides the tasks. */
  const others: Partial<Record<ThreadSection, () => number>> = {
    'Needs you': () =>
      (chatNeedsUser(props.projectId) ? 1 : 0) +
      unstarted().length +
      failedLaunches(chatId()).length +
      (props.memory.view.error ? 1 : 0),
    Proposed: () =>
      taskProposals(chatId()).length +
      memoryProposals(props.memory).length +
      scheduleProposals(props.projectId).length,
    'Up next': () => queue.listed().length,
  };
  const count = (section: ThreadSection) => layout.count(section) + (others[section]?.() ?? 0);
  const shows = (section: ThreadSection) =>
    count(section) > 0 ||
    layout.rows(section).length > 0 ||
    (section === 'Up next' && queue.rows().length > 0);

  const ThreadRows = (at: { section: ThreadSection }) => (
    <Show when={layout.rows(at.section).length}>
      <ul>
        <For each={layout.rows(at.section)}>
          {(row) => (
            <ThreadRow
              update={row()}
              news={news().get(row().task.id)}
              watching={props.watching}
              open={requests.isOpen(row().task.id)}
              onToggle={() => requests.toggle(row().task.id)}
            />
          )}
        </For>
      </ul>
    </Show>
  );
  /** What follows or precedes the tasks in a group. */
  const extras: Partial<
    Record<ThreadSection, { before?: () => JSX.Element; after?: () => JSX.Element }>
  > = {
    'Needs you': {
      before: () => <ChatQuestionRow projectId={props.projectId} />,
      after: () => (
        <div class="thread-cards">
          <For each={unstarted()}>
            {(task) => <UnstartedTask creatorTaskId={chatId()} task={task} />}
          </For>
          <For each={failedLaunches(chatId())}>
            {(attempt) => (
              <article class="task-suggestion">
                <div class="task-suggestion-title">{attempt.name}</div>
                <p class="task-suggestion-tldr">
                  Project chat could not create this task
                  {attempt.error ? `: ${attempt.error}` : '.'}
                </p>
                <div class="task-suggestion-actions">
                  <button type="button" onClick={() => dismissFailedLaunch(attempt.requestId)}>
                    Dismiss
                  </button>
                </div>
              </article>
            )}
          </For>
          <MemoryReadError memory={props.memory} />
        </div>
      ),
    },
    // Below the rows it is about: Git finds it out only after they show.
    'Ready for review': {
      after: () => (
        <div class="threads-order">
          <ReviewOrder reviews={changedReviews()} threads={unmerged()} />
        </div>
      ),
    },
    Proposed: {
      after: () => (
        <div class="thread-cards">
          {/* A task reads the memory as it starts, so the goal and rules Project chat
                proposes come before the tasks it proposes; what other tasks noted can wait. */}
          <MemoryProposalCards
            projectId={props.projectId}
            memory={props.memory}
            from="project-chat"
          />
          <TaskProposalCards creatorTaskId={chatId()} />
          <MemoryProposalCards projectId={props.projectId} memory={props.memory} from="tasks" />
          <ScheduleProposalCards projectId={props.projectId} />
        </div>
      ),
    },
  };
  const isEmpty = () => !threadSections.some(shows);
  const guard = (list: HTMLElement) => {
    hold.watch(list);
    createEffect(on(() => props.watching, guardThreadList(list)));
  };
  restoreFocusOnReturn();
  return (
    <div ref={guard} class="threads-list">
      <Show when={isEmpty()}>
        <p class="threads-empty">No open tasks.</p>
      </Show>
      <For each={threadSections}>
        {(section) => (
          <Show when={shows(section)}>
            <Show
              when={section !== 'Up next'}
              fallback={
                // Each starts by itself as a place frees up, so the line stays folded.
                <details class="threads-group" aria-label={section}>
                  <summary>
                    <h3>
                      {section} <small>· {count(section)}</small>
                    </h3>
                  </summary>
                  <QueuedTasks creatorTaskId={chatId()} list={queue} />
                </details>
              }
            >
              <section
                class="threads-group"
                aria-label={section}
                data-needs-you={section === 'Needs you' ? '' : undefined}
              >
                <h3>
                  {section} <small>· {count(section)}</small>
                </h3>
                {extras[section]?.before?.()}
                <ThreadRows section={section} />
                {extras[section]?.after?.()}
              </section>
            </Show>
          </Show>
        )}
      </For>
      <button
        type="button"
        class="threads-history"
        onClick={() => openProjectTab(props.projectId, 'tasks')}
      >
        Closed tasks are in History
      </button>
    </div>
  );
}

/**
 * A thread opened from this list hides it; when the thread closes and focus
 * went nowhere with it, focus returns to the thread's row.
 */
function restoreFocusOnReturn(): void {
  createEffect(
    on(projectThreadId, (_id, previous) => {
      if (!previous || threadReplacesPage()) return;
      const lost = !document.activeElement || document.activeElement === document.body;
      if (!lost) return;
      // After the page shows again: a hidden row cannot take focus.
      queueMicrotask(() =>
        document
          .querySelector<HTMLButtonElement>(`.thread-row[data-task-id="${CSS.escape(previous)}"]`)
          ?.focus(),
      );
    }),
  );
}

/** Project chat's own question or stop, which stands at its prompt box. */
function ChatQuestionRow(props: { projectId: string }) {
  const chatId = () => kanbanAgentTaskId(props.projectId);
  return (
    <Show when={chatNeedsUser(props.projectId)}>
      {(why) => (
        <button
          type="button"
          class="thread-row"
          title="Go to Project chat’s prompt box, where you answer it"
          onClick={() => {
            closeThreadSheet();
            openProjectChat(props.projectId);
          }}
        >
          <TaskGlyph taskId={chatId()} />
          <span class="thread-text">
            <span class="thread-name">Project chat</span>
            <small class="thread-line" title={why()}>
              {why()}
            </small>
          </span>
        </button>
      )}
    </Show>
  );
}

function stopTask(task: Task): void {
  void Promise.all(task.agentIds.map((agentId) => invoke(IPC.KillAgent, { agentId }))).catch(
    (error: unknown) => showNotification(errMessage(error), { tone: 'error' }),
  );
}

function ThreadRow(props: {
  update: ThreadUpdate;
  /** What changed on it while the user was away. */
  news?: ThreadUpdate;
  watching: boolean;
  /** Whether its request shows in full. */
  open: boolean;
  onToggle: () => void;
}) {
  const task = () => props.update.task;
  const asks = () => props.update.answer !== undefined;
  const folded = () => asks() && !props.open;
  const line = createMemo(() => {
    const { answer } = props.update;
    // Folded, a request is one line like any other; in full it shows below.
    if (answer && !folded())
      return answer.question ?? (answer.approval ? 'Approval requested' : 'Needs input');
    return threadRowLine(props.update);
  });
  // The request below opens with the same words.
  const asksBelow = () => {
    const answer = props.update.answer;
    return !!answer && !folded() && !answer.question && isAgentChat(task(), answer.agentId);
  };
  const changes = () => [props.news?.detail, props.news?.checks].filter(Boolean).join(' · ');
  const since = createMemo(() => {
    const at = activityLine(task()).since;
    if (at) return at;
    const input = Date.parse(task().lastInputAt ?? '');
    return Number.isNaN(input) ? undefined : input;
  });
  const running = () => task().agentIds.some((id) => store.agents[id]?.status === 'running');
  /** The failure behind a line that only says who deals with it. */
  const tooltip = () =>
    props.update.group === 'Failed'
      ? [line(), props.update.detail || props.update.failures].filter(Boolean).join('\n')
      : line();
  return (
    <li class="thread-item" data-asks={asks() ? '' : undefined}>
      <div class="thread-head">
        <button
          type="button"
          class="thread-row"
          data-task-id={task().id}
          aria-expanded={asks() ? props.open : undefined}
          title={
            folded()
              ? `Show what ${task().name} asks`
              : `Open ${task().name}${threadsOpenHere() ? ' beside Project chat' : ''}`
          }
          onClick={() => (folded() ? props.onToggle() : openThread(task().id))}
        >
          <TaskGlyph taskId={task().id} />
          <span class="thread-text">
            <span class="thread-name">{task().name}</span>
            <Show when={!asksBelow()}>
              <small
                class="thread-line"
                classList={{ whole: !folded() && !!props.update.answer?.question }}
                title={asks() ? undefined : tooltip()}
              >
                {/* Reserved when empty, so a line arriving does not move the rows below. */}
                {line() || ' '}
              </small>
            </Show>
          </span>
          <span class="thread-meta">
            <span>
              <Show when={props.news}>
                <span
                  class="thread-new"
                  title={`While you were away: ${changes() || 'Task updated'}`}
                >
                  New
                </span>
              </Show>
              <Show when={since()}>{(at) => formatRelativeAge(at(), boardNow())}</Show>
            </span>
            <Show when={prNumber(task())}>{(pr) => <span class="thread-pr">{pr()}</span>}</Show>
          </span>
        </button>
        {/* One slot in every row, so names and ages line up whatever it holds. */}
        <span class="thread-side">
          <Show
            when={asks()}
            fallback={
              <Show when={running()}>
                <button
                  type="button"
                  class="thread-stop"
                  title={`Stop ${task().name}; keep its worktree`}
                  aria-label={`Stop ${task().name}`}
                  onClick={() => stopTask(task())}
                >
                  <StopIcon size={12} />
                </button>
              </Show>
            }
          >
            <button
              type="button"
              class="thread-toggle"
              aria-label={`${props.open ? 'Fold' : 'Unfold'} what ${task().name} asks`}
              title={props.open ? 'Fold this request' : 'Show this request in full'}
              onClick={() => props.onToggle()}
            >
              <Show when={props.open} fallback={<ChevronRightIcon size={12} />}>
                <ChevronDownIcon size={12} />
              </Show>
            </button>
          </Show>
        </span>
      </div>
      <Show when={!folded()}>
        <ThreadAnswer update={props.update} watching={props.watching} />
        <ThreadFinish update={props.update} />
      </Show>
    </li>
  );
}
