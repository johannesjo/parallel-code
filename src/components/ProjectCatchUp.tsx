import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from 'solid-js';
import { openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { threadGroups, createProjectCatchUp, type ThreadUpdate } from '../store/project-catch-up';
import { projectThreadId } from '../store/project-thread-view';
import { taskPrUrl } from '../store/task-prs';
import { setThreadNews, threadNews } from '../store/thread-news';
import type { Task } from '../store/types';
import { checkMergeImpact, mergeImpactCandidates } from './merge-impact';

function TaskLink(props: { task: Task }) {
  return (
    <button
      type="button"
      class="project-chat-report-link"
      onClick={() => openThread(props.task.id)}
    >
      {props.task.name}
    </button>
  );
}

/** Marks the changed threads' rows on the project page, until the user has opened them. */
function createThreadNews(
  projectId: string,
  { rows, updates }: Pick<ReturnType<typeof createProjectCatchUp>, 'rows' | 'updates'>,
  focused: Accessor<boolean>,
) {
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  // From visits before this one, about threads the user has not opened since.
  const [earlier, setEarlier] = createSignal(untrack(() => [...threadNews(projectId).values()]));
  /** Whether the thread is still where the mark says it got to. */
  const holds = (mark: ThreadUpdate) =>
    rows().some((read) => {
      const { group, marker } = read();
      return (
        marker.id === mark.marker.id && group === mark.group && marker.event === mark.marker.event
      );
    });
  // The newest last, which is the one that counts for its thread.
  const news = createMemo(() =>
    [...earlier().filter(holds), ...updates()].filter(
      (row) => !row.ownChat && !opened().has(row.task.id),
    ),
  );
  createEffect(
    on([focused, projectThreadId], ([here, thread], before) => {
      if (!here) return void (before?.[0] && setEarlier(untrack(news)));
      // A new visit brings its own news, except about the thread it returns to.
      const seen = before?.[0] ? untrack(opened) : [];
      setOpened(new Set(thread ? [...seen, thread] : seen));
    }),
  );
  createEffect(() => setThreadNews(projectId, news()));
}

/**
 * What changed while the user was away: a recap above the conversation or, beside Threads,
 * which lists the same tasks already, only a mark on their rows.
 */
export function ProjectCatchUp(props: {
  projectId: string;
  focused: boolean;
  besideThreads: boolean;
}) {
  const projectId = untrack(() => props.projectId);
  const focused = () => props.focused;
  const catchUp = createProjectCatchUp(projectId, focused);
  const { reviewThreads, updates } = catchUp;
  createThreadNews(projectId, catchUp, focused);
  return (
    <Show when={!props.besideThreads && updates().length}>
      <details class="project-catch-up" open>
        <summary>While you were away · {updates().length}</summary>
        <For each={threadGroups}>
          {(group) => {
            const rows = createMemo(() => updates().filter((row) => row.group === group));
            return (
              <Show when={rows().length}>
                <h4>{group === 'Idle' ? 'Other updates' : group}</h4>
                <Show when={group === 'Ready for review'}>
                  <ReviewOrder reviews={rows().map((row) => row.task)} threads={reviewThreads()} />
                </Show>
                <For each={rows()}>
                  {(row) => (
                    <div class="catch-up-row">
                      <Show when={!row.ownChat} fallback="Project chat">
                        <TaskLink task={row.task} />
                      </Show>
                      {row.detail && ` · ${row.detail}`}
                      <Show when={row.checks}>{(checks) => <small> · {checks()}</small>}</Show>
                    </div>
                  )}
                </For>
              </Show>
            );
          }}
        </For>
      </details>
    </Show>
  );
}

interface Suggestion {
  first: Task;
  other: Task;
  reason: string;
}

// Find one starting point. Bound the number of Git simulations on a large return.
// Only compare followed worktrees: every task we name must still be a live link.
export function ReviewOrder(props: { reviews: Task[]; threads: Task[] }) {
  const [hint, setHint] = createSignal<Suggestion>();
  const [partial, setPartial] = createSignal(false);
  const input = createMemo(
    () => {
      const tasks = props.threads.filter(
        (task) => task.gitIsolation === 'worktree' && task.branchName,
      );
      return {
        reviewIds: props.reviews.filter((task) => tasks.includes(task)).map((task) => task.id),
        versions: tasks.map((task) => {
          const git = store.taskGitStatus[task.id];
          return [
            task.id,
            task.branchName,
            task.baseBranch,
            taskPrUrl(task),
            git?.head_sha,
            git?.has_uncommitted_changes,
          ];
        }),
      };
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  createEffect(() => {
    const { reviewIds, versions } = input();
    setHint(undefined);
    setPartial(false);
    if (versions.length < 2 || !reviewIds.length) return;
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    const tasks = untrack(() => Object.fromEntries(props.threads.map((task) => [task.id, task])));
    async function check() {
      let incomplete = reviewIds.length > 3;
      for (const id of reviewIds.slice(0, 3)) {
        const first = tasks[id];
        const project = store.projects.find((p) => p.id === first.projectId);
        if (!project) return;
        const { result, unchecked } = await checkMergeImpact({
          projectRoot: project.path,
          branch: first.branchName,
          base: first.baseBranch ?? null,
          viaPullRequest: Boolean(taskPrUrl(first)),
          candidates: mergeImpactCandidates(first, tasks),
        });
        if (cancelled) return;
        if (
          unchecked ||
          result.status === 'unknown' ||
          result.impacts.some((impact) => impact.unknown !== undefined)
        )
          incomplete = true;
        for (const impact of result.impacts) {
          const other = tasks[impact.taskId];
          const file = impact.newConflicts[0] ?? impact.uncommittedOverlap[0];
          if (!other || !file) continue;
          setHint({
            first,
            other,
            reason: impact.newConflicts.length
              ? `would face a new conflict in ${file} after that merge.`
              : `has uncommitted edits in ${file}. A conflict is possible.`,
          });
          setPartial(incomplete);
          return;
        }
      }
      setPartial(incomplete);
    }
    void untrack(check).catch(() => {
      if (!cancelled) setPartial(true);
    });
  });
  return (
    <>
      <Show when={hint()}>
        {(order) => (
          <p>
            Review <TaskLink task={order().first} /> first. <TaskLink task={order().other} />{' '}
            {order().reason}
          </p>
        )}
      </Show>
      <Show when={partial()}>
        <p>Some overlaps could not be checked.</p>
      </Show>
    </>
  );
}
