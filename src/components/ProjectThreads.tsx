// The project page's Threads view: the tasks Project chat follows, grouped by
// what they need, each with one line on what it is doing now. As the thread
// list beside the coordinator chat in Claude Projects, it keeps the detail out
// of Project chat: a click opens the task to the chat's right.

import { For, Show, createEffect, createMemo, on, onCleanup } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { agentThreads, openThread } from '../store/agent-threads';
import { latestAgentMessage } from '../store/agent-message';
import { setLibraryView } from '../store/library-page';
import { taskPlanView } from '../store/task-plan';
import { hasOpenFeedback } from '../store/pr-follow-up';
import { createThreadUpdates, threadGroups, type ThreadUpdate } from '../store/project-catch-up';
import { projectThreadId, threadReplacesPage } from '../store/project-thread-view';
import type { Project, Task } from '../store/types';
import { formatRelativeAge } from '../lib/relativeAge';
import { plainMarkdownLine } from '../lib/plain-markdown';
import {
  activityLine,
  boardNow,
  cardTaskState,
  firstLine,
  stateLabel,
  useBoardClock,
  type CardTaskState,
} from './board/task-state';
import { TaskGlyph } from './board/TaskStatus';
import { taskPrUrl } from './pr-actions';

/**
 * One line on the thread: the plan step in progress while it works, else what
 * its agent is doing or last said. A waiting thread names what it waits for.
 */
export function threadLine(task: Task, state: CardTaskState): string {
  const step =
    state === 'active'
      ? taskPlanView(task.id).steps.find((s) => s.status === 'in_progress')?.step
      : undefined;
  const reply = latestAgentMessage(task);
  const said =
    step ||
    (reply.isReply ? plainMarkdownLine(firstLine(reply.text)) : '') ||
    activityLine(task).text;
  if (state === 'active' || state === 'idle') return said;
  // GitHub may take the merge already, but the user hears so only once these are resolved.
  const isReviewOpen = state === 'ready' && hasOpenFeedback(task);
  const label = isReviewOpen ? 'Review comments open' : stateLabel(task, state);
  return said ? `${label} · ${said}` : label;
}

/** `#599` for a GitHub pull request link, else nothing. */
function prNumber(task: Task): string | undefined {
  const match = /\/pull\/(\d+)/.exec(taskPrUrl(task) ?? '');
  return match ? `#${match[1]}` : undefined;
}

export function ProjectThreads(props: { project: Project }) {
  onCleanup(useBoardClock());
  const tasks = createMemo(() => agentThreads(kanbanAgentTaskId(props.project.id)));
  // Keep the row and its focus while a different thread changes groups.
  const rows = createThreadUpdates(() => tasks());
  restoreFocusOnReturn();
  return (
    <div
      class="threads-body"
      id="library-view"
      role="tabpanel"
      aria-labelledby="library-tab-threads"
    >
      <Show
        when={tasks().length}
        fallback={
          <p class="threads-empty">
            Tasks Project chat starts, or that you hand to it, show here while they are open.
          </p>
        }
      >
        <For each={threadGroups}>
          {(group) => {
            const members = createMemo(() => rows().filter((row) => row().group === group), [], {
              equals: (a, b) => a.length === b.length && a.every((task, i) => task === b[i]),
            });
            return (
              <Show when={members().length}>
                <section class="threads-group" aria-label={group}>
                  <h3>
                    {group} <small>· {members().length}</small>
                  </h3>
                  <ul>
                    <For each={members()}>
                      {(row) => <ThreadRow task={row().task} update={row()} />}
                    </For>
                  </ul>
                </section>
              </Show>
            );
          }}
        </For>
      </Show>
      <button type="button" class="threads-history" onClick={() => setLibraryView('tasks')}>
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

function ThreadRow(props: { task: Task; update: ThreadUpdate }) {
  const line = createMemo(() => {
    const { group, detail, landing, checks } = props.update;
    if (group === 'Decisions') return detail;
    if (group === 'Failed') return detail || checks || 'Failed';
    if (landing) return landing;
    if (group === 'Idle' && props.update.done) return 'PR merged';
    return threadLine(props.task, cardTaskState(props.task));
  });
  const since = createMemo(() => {
    const at = activityLine(props.task).since;
    if (at) return at;
    const input = props.task.lastInputAt ? Date.parse(props.task.lastInputAt) : NaN;
    return Number.isNaN(input) ? undefined : input;
  });
  return (
    <li>
      <button
        type="button"
        class="thread-row"
        data-task-id={props.task.id}
        title={`Open ${props.task.name} beside Project chat`}
        onClick={() => openThread(props.task.id)}
      >
        <TaskGlyph taskId={props.task.id} />
        <span class="thread-text">
          <span class="thread-name">{props.task.name}</span>
          <small class="thread-line" title={line()}>
            {/* Reserved when empty, so a line arriving does not move the rows below. */}
            {line() || ' '}
          </small>
        </span>
        <span class="thread-meta">
          <Show when={since()}>{(at) => <span>{formatRelativeAge(at(), boardNow())}</span>}</Show>
          <Show when={prNumber(props.task)}>{(pr) => <span class="thread-pr">{pr()}</span>}</Show>
        </span>
      </button>
    </li>
  );
}
