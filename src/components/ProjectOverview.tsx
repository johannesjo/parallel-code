// A project's overview: its entry page. Shows what needs a look across the
// project's features, and leads into each of them.

import { For, Show, createMemo, createResource, type JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { outcomeLabel, type LibraryIndexEntry } from '../../electron/shared/library';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { abbreviateHomePath } from '../lib/path';
import { withViewTransition } from '../lib/viewTransition';
import { store } from '../store/core';
import { openGitHubIssues } from '../store/github';
import { openKanban } from '../store/kanban';
import { libraryRevision, openLibraryEntry, setLibraryView } from '../store/library-page';
import { startProjectTask } from '../store/store';
import type { Project, Task } from '../store/types';
import { LibraryHeader } from './LibraryHeader';
import { openTask } from './board/task-state';
import type { ProjectMemory } from './MemoryPanel';
import { nextRunLabel } from './SchedulesPanel';
import { boardLanes } from './task-board-lanes';

const RECENT_LIMIT = 5;
const PROPOSAL_LIMIT = 3;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectOverview(props: {
  project: Project;
  memory: ProjectMemory;
  memoryNote?: string;
}) {
  return (
    <>
      <LibraryHeader
        project={props.project}
        memoryNote={props.memoryNote}
        subtitle={abbreviateHomePath(props.project.path)}
      />
      <div
        class="overview-body"
        id="library-view"
        role="tabpanel"
        aria-labelledby="library-tab-overview"
      >
        <OpenTasks projectId={props.project.id} />
        <PlanCard projectId={props.project.id} />
        <MemoryCard memory={props.memory} />
        <SchedulesCard project={props.project} />
        <RecentCard projectId={props.project.id} />
      </div>
    </>
  );
}

function Card(props: { title: string; note?: string; children: JSX.Element; footer: JSX.Element }) {
  return (
    <section class="overview-card" aria-label={props.title}>
      <h3>
        {props.title}
        <Show when={props.note}>{(note) => <small> · {note()}</small>}</Show>
      </h3>
      {props.children}
      <footer class="library-actions">{props.footer}</footer>
    </section>
  );
}

/** Open tasks of the project, minimized ones included, project page agents left out. */
function openProjectTasks(projectId: string): Task[] {
  return [...new Set([...store.taskOrder, ...store.collapsedTaskOrder])]
    .map((id) => store.tasks[id])
    .filter(
      (task): task is Task =>
        !!task && task.projectId === projectId && !isHiddenAgentTaskId(task.id),
    );
}

function OpenTasks(props: { projectId: string }) {
  const tasks = createMemo(() => openProjectTasks(props.projectId));
  // Grouped as the board groups them, so "Needs you" leads.
  const lanes = createMemo(() => boardLanes(tasks()).filter((lane) => lane.tasks.length));
  return (
    <Card
      title="Open tasks"
      note={tasks().length ? String(tasks().length) : undefined}
      footer={
        <button type="button" onClick={() => startProjectTask(props.projectId)}>
          New task
        </button>
      }
    >
      <Show when={lanes().length} fallback={<p class="library-empty">No open tasks.</p>}>
        <For each={lanes()}>
          {(lane) => (
            <>
              <h4>{lane.title}</h4>
              <ul class="overview-list" aria-label={lane.title}>
                <For each={lane.tasks}>
                  {(task) => (
                    <li>
                      {/* As the board opens it: minimized tasks come back, an asking pane gets focus. */}
                      <button type="button" onClick={() => openTask(task)}>
                        {task.name}
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </>
          )}
        </For>
      </Show>
    </Card>
  );
}

function PlanCard(props: { projectId: string }) {
  const openPlan = () => {
    const projectId = props.projectId;
    withViewTransition(() => openKanban(projectId));
  };
  return (
    <Card
      title="Plan"
      footer={
        <>
          <button type="button" onClick={openPlan}>
            Open plan
          </button>
          <button type="button" onClick={() => openGitHubIssues(props.projectId)}>
            GitHub issues
          </button>
        </>
      }
    >
      <p class="library-meta">
        The plan board, with Project chat: an agent that starts tasks from the plan and follows up
        on them. Issues can be turned into tasks.
      </p>
    </Card>
  );
}

function MemoryCard(props: { memory: ProjectMemory }) {
  const entries = () => props.memory.current()?.entries ?? [];
  const active = () => entries().filter((entry) => entry.status === 'active').length;
  const proposed = () => entries().filter((entry) => entry.status === 'proposed');
  const note = () => {
    if (!props.memory.current()) return undefined;
    const parts = [`${active()} active`];
    if (proposed().length) parts.push(`${proposed().length} to review`);
    return parts.join(', ');
  };
  return (
    <Card
      title="Memory"
      note={note()}
      footer={
        <button type="button" onClick={() => setLibraryView('memory')}>
          {proposed().length ? 'Review proposals' : 'Open memory'}
        </button>
      }
    >
      <Show
        when={proposed().length}
        fallback={
          <p class="library-meta">
            Decisions and constraints every new task starts with. Agents propose them; you accept.
          </p>
        }
      >
        <ul class="overview-plain">
          <For each={proposed().slice(0, PROPOSAL_LIMIT)}>
            {(entry) => <li>{entry.summary || entry.text}</li>}
          </For>
        </ul>
      </Show>
    </Card>
  );
}

function scheduleStatus(missedAt: string | undefined, label: string): string {
  return missedAt ? `Missed ${timeFormat.format(new Date(missedAt))}` : label;
}

function SchedulesCard(props: { project: Project }) {
  const schedules = () => props.project.schedules ?? [];
  return (
    <Card
      title="Schedules"
      footer={
        <button type="button" onClick={() => setLibraryView('schedules')}>
          Open schedules
        </button>
      }
    >
      <Show
        when={schedules().length}
        fallback={
          <p class="library-meta">
            Nothing scheduled. A schedule starts a task from a recurring prompt.
          </p>
        }
      >
        <ul class="overview-plain overview-rows">
          <For each={schedules()}>
            {(schedule) => (
              <li>
                <span>{schedule.name}</span>
                <small>{scheduleStatus(schedule.missedAt, nextRunLabel(schedule))}</small>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Card>
  );
}

function RecentCard(props: { projectId: string }) {
  const [entries] = createResource(
    () => ({ projectId: props.projectId, revision: libraryRevision() }),
    ({ projectId }) => invoke<LibraryIndexEntry[]>(IPC.LibraryList, { projectId }),
  );
  // Reading an errored resource throws, so every read goes through this.
  const loaded = () => (entries.error ? undefined : entries.latest);
  return (
    <Card
      title="Recently finished"
      footer={
        <button type="button" onClick={() => setLibraryView('tasks')}>
          Open Library
        </button>
      }
    >
      <Show
        when={!entries.error}
        fallback={<p class="library-error">Could not read the Library.</p>}
      >
        {/* Nothing until the list arrives, so the empty note never flashes by. */}
        <Show when={loaded()}>
          {(list) => (
            <Show
              when={list().length}
              fallback={
                <p class="library-meta">Tasks you close or merge in this project appear here.</p>
              }
            >
              <ul class="overview-list" aria-label="Recently finished">
                <For each={list().slice(0, RECENT_LIMIT)}>
                  {(entry) => (
                    <li>
                      <button type="button" onClick={() => openLibraryEntry(entry.id)}>
                        {entry.name}
                        <small>
                          {outcomeLabel(entry.outcome)} · {dateFormat.format(entry.closedAt)}
                        </small>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Show>
    </Card>
  );
}
