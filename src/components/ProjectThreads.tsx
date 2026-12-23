// The project page's Threads view: the tasks Project chat follows, grouped by
// what they need, each with one line on what it is doing now. As the thread
// list beside the coordinator chat in Claude Projects, it keeps the detail out
// of Project chat: a click opens the task to the chat's right.

import { For, Show, createEffect, createMemo, on, onCleanup } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { isAgentChat } from '../store/agent-chat';
import { agentThreads, openThread } from '../store/agent-threads';
import { latestAgentMessage } from '../store/agent-message';
import { chatTabShown, setLibraryView } from '../store/library-page';
import { taskPlanView } from '../store/task-plan';
import { hasOpenFeedback } from '../store/pr-follow-up';
import { createThreadUpdates, threadGroups, type ThreadUpdate } from '../store/project-catch-up';
import { projectThreadId, threadReplacesPage } from '../store/project-thread-view';
import { finishRequest } from '../store/finish-request-state';
import { threadNews } from '../store/thread-news';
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
import { ReviewOrder } from './ProjectCatchUp';
import { ThreadAnswer } from './ThreadAnswer';
import { ThreadFinish } from './ThreadFinish';
import { guardThreadList } from './thread-list-guard';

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
  const watching = () => !threadReplacesPage() && !chatTabShown();
  const news = () => threadNews(props.project.id);
  const changedReviews = createMemo(() =>
    rows().flatMap((row) =>
      row().group === 'Ready for review' && news().has(row().task.id) ? [row().task] : [],
    ),
  );
  const unmerged = createMemo(() => rows().flatMap((row) => (row().done ? [] : [row().task])));
  restoreFocusOnReturn();
  const guard = (list: HTMLElement) => createEffect(on(watching, guardThreadList(list)));
  return (
    <div
      ref={guard}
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
                      {(row) => (
                        <ThreadRow
                          update={row()}
                          news={news().get(row().task.id)}
                          watching={watching()}
                        />
                      )}
                    </For>
                  </ul>
                  {/* Below the rows it is about: Git finds it out only after they show. */}
                  <Show when={group === 'Ready for review'}>
                    <div class="threads-order">
                      <ReviewOrder reviews={changedReviews()} threads={unmerged()} />
                    </div>
                  </Show>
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

function ThreadRow(props: {
  update: ThreadUpdate;
  /** What changed on it while the user was away. */
  news?: ThreadUpdate;
  watching: boolean;
}) {
  const task = () => props.update.task;
  const line = createMemo(() => {
    const { group, detail, landing, failures, answer } = props.update;
    if (answer) {
      // A question that ends a long message is shown with what leads up to it, not all of it.
      return answer.question ?? (answer.approval ? 'Approval requested' : 'Needs input');
    }
    if (group === 'Decisions') return detail;
    if (group === 'Failed') return detail || failures || 'Failed';
    if (landing) return landing;
    if (group === 'Idle' && props.update.done) return 'PR merged';
    // Its request, with the button below, says where it stands.
    if (group === 'Ready for review' && finishRequest(task().id)) return detail;
    return threadLine(task(), cardTaskState(task()));
  });
  // The request below opens with the same words.
  const asksBelow = () => {
    const answer = props.update.answer;
    return !!answer && !answer.question && isAgentChat(task(), answer.agentId);
  };
  const changes = () => [props.news?.detail, props.news?.checks].filter(Boolean).join(' · ');
  const since = createMemo(() => {
    const at = activityLine(task()).since;
    if (at) return at;
    const input = Date.parse(task().lastInputAt ?? '');
    return Number.isNaN(input) ? undefined : input;
  });
  return (
    <li class="thread-item">
      <button
        type="button"
        class="thread-row"
        data-task-id={task().id}
        title={`Open ${task().name} beside Project chat`}
        onClick={() => openThread(task().id)}
      >
        <TaskGlyph taskId={task().id} />
        <span class="thread-text">
          <span class="thread-name">{task().name}</span>
          <Show when={!asksBelow()}>
            <small
              class="thread-line"
              classList={{ whole: !!props.update.answer?.question }}
              title={props.update.answer ? undefined : line()}
            >
              {/* Reserved when empty, so a line arriving does not move the rows below. */}
              {line() || ' '}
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
      <ThreadAnswer update={props.update} watching={props.watching} />
      <ThreadFinish update={props.update} />
    </li>
  );
}
