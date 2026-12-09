// The project page's Threads view: the tasks Project chat follows, grouped by
// what they need, each with one line on what it is doing now. As the thread
// list beside the coordinator chat in Claude Projects, it keeps the detail out
// of Project chat: a click opens the task to the chat's right.

import { For, Show, createMemo, onCleanup } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { agentThreads, openThread } from '../store/agent-threads';
import { latestAgentMessage } from '../store/agent-message';
import { setLibraryView } from '../store/library-page';
import { taskPlanView } from '../store/task-plan';
import type { Project, Task } from '../store/types';
import { formatRelativeAge } from '../lib/relativeAge';
import {
  activityLine,
  boardNow,
  cardTaskState,
  stateLabel,
  useBoardClock,
  type CardTaskState,
} from './board/task-state';
import { TaskGlyph } from './board/TaskStatus';
import { taskPrUrl } from './pr-actions';

export type ThreadGroup = 'waiting' | 'working' | 'idle';

/** Waiting on the user leads: it is the only group that asks for anything. */
const GROUPS: { group: ThreadGroup; title: string }[] = [
  { group: 'waiting', title: 'Waiting on you' },
  { group: 'working', title: 'Working' },
  { group: 'idle', title: 'Idle' },
];

export function threadGroup(state: CardTaskState): ThreadGroup {
  if (state === 'needs_input' || state === 'error' || state === 'review') return 'waiting';
  return state === 'active' ? 'working' : 'idle';
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? ''
  );
}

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
  const said = step || (reply.isReply ? firstLine(reply.text) : '') || activityLine(task).text;
  if (threadGroup(state) !== 'waiting') return said;
  const label = stateLabel(task, state);
  return said ? `${label} · ${said}` : label;
}

/** `#599` for a GitHub pull request link, else nothing. */
function prNumber(task: Task): string | undefined {
  const match = /\/pull\/(\d+)/.exec(taskPrUrl(task) ?? '');
  return match ? `#${match[1]}` : undefined;
}

export function ProjectThreads(props: { project: Project }) {
  onCleanup(useBoardClock());
  const threads = createMemo(() =>
    agentThreads(kanbanAgentTaskId(props.project.id)).map((task) => ({
      task,
      state: cardTaskState(task),
    })),
  );
  const groups = createMemo(() =>
    GROUPS.map((g) => ({
      ...g,
      threads: threads().filter((t) => threadGroup(t.state) === g.group),
    })).filter((g) => g.threads.length),
  );
  return (
    <div
      class="threads-body"
      id="library-view"
      role="tabpanel"
      aria-labelledby="library-tab-threads"
    >
      <Show
        when={groups().length}
        fallback={
          <p class="threads-empty">
            Tasks Project chat starts, or that you hand to it, show here while they are open.
          </p>
        }
      >
        <For each={groups()}>
          {(group) => (
            <section class="threads-group" aria-label={group.title}>
              <h3>
                {group.title} <small>· {group.threads.length}</small>
              </h3>
              <ul>
                <For each={group.threads}>
                  {(thread) => <ThreadRow task={thread.task} state={thread.state} />}
                </For>
              </ul>
            </section>
          )}
        </For>
      </Show>
      <button type="button" class="threads-history" onClick={() => setLibraryView('tasks')}>
        Closed tasks are in History
      </button>
    </div>
  );
}

function ThreadRow(props: { task: Task; state: CardTaskState }) {
  const line = createMemo(() => threadLine(props.task, props.state));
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
