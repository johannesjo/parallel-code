// A project's overview: its entry page. Shows what needs a look across the
// project's features, and leads into each of them.

import { For, Show, createMemo, createResource, type JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { isServed } from '../../electron/shared/memory';
import {
  outcomeLabel,
  type LibraryIndexEntry,
  type LibraryOutcome,
} from '../../electron/shared/library';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { withoutViewTransition } from '../lib/viewTransition';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { store } from '../store/core';
import { openGitHubIssues } from '../store/github';
import { openKanban } from '../store/kanban';
import { libraryRevision, openLibraryEntry, setLibraryView } from '../store/library-page';
import { startProjectTask } from '../store/store';
import { getTaskAttentionState, getTaskDotStatus } from '../store/taskStatus';
import type { Project, Task } from '../store/types';
import { openTask } from '../store/task-state';
import {
  ChevronRightSmallIcon,
  ClockIcon,
  CloseThinIcon,
  GitHubIcon,
  GitMergeIcon,
  MinusIcon,
  PlanIcon,
} from './icons';
import type { ProjectMemory } from './MemoryPanel';
import { nextRunLabel } from './SchedulesPanel';
import { StatusDot } from './StatusDot';
import { boardLanes } from '../store/task-board-lanes';

const RECENT_LIMIT = 5;
const PROPOSAL_LIMIT = 3;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ProjectOverview(props: { project: Project; memory: ProjectMemory }) {
  return (
    <div
      class="overview-body"
      id="library-view"
      role="tabpanel"
      aria-labelledby="library-tab-overview"
    >
      <div class="overview-grid">
        <div class="overview-column">
          <ProjectBrief memory={props.memory} />
          <OpenTasks projectId={props.project.id} />
          <RecentCard projectId={props.project.id} />
        </div>
        <div class="overview-column">
          <PlanCard projectId={props.project.id} />
          <MemoryCard memory={props.memory} />
          <SchedulesCard project={props.project} />
        </div>
      </div>
    </div>
  );
}

const BRIEF_SECTIONS = [
  { kind: 'goal', title: 'Current goal', empty: 'No goal set' },
  { kind: 'constraint', title: 'Standing instructions', empty: 'No instructions yet' },
  { kind: 'open-decision', title: 'Open decisions', empty: 'No pending decisions' },
];

function ProjectBrief(props: { memory: ProjectMemory }) {
  const view = () => props.memory.current();
  return (
    <Panel
      title="Project brief"
      action={{ label: 'Edit in Memory', run: () => setLibraryView('memory') }}
    >
      <Show
        when={view()}
        fallback={
          <p class="overview-note">{props.memory.view.error ? 'Brief unavailable' : 'Loading…'}</p>
        }
      >
        {(current) => (
          <For each={BRIEF_SECTIONS}>
            {(section) => (
              <>
                <h4>{section.title}</h4>
                <For
                  each={current().entries.filter(
                    (entry) =>
                      entry.status === 'active' &&
                      entry.kind === section.kind &&
                      isServed(current().staleness[entry.id]),
                  )}
                  fallback={<p class="overview-note">{section.empty}</p>}
                >
                  {(entry) => <p class="overview-note brief-entry">{entry.text}</p>}
                </For>
              </>
            )}
          </For>
        )}
      </Show>
    </Panel>
  );
}

/** A titled panel; its one routine action sits in the title row, quiet until hovered. */
function Panel(props: {
  title: string;
  note?: string;
  action: { label: string; run: () => void } | undefined;
  children: JSX.Element;
}) {
  return (
    <section class="overview-panel" aria-label={props.title}>
      <header>
        <h3>
          {props.title}
          <Show when={props.note}>{(note) => <small> · {note()}</small>}</Show>
        </h3>
        <Show when={props.action}>
          {(action) => (
            <button type="button" class="overview-action" onClick={() => action().run()}>
              {action().label}
            </button>
          )}
        </Show>
      </header>
      {props.children}
    </section>
  );
}

/** One clickable row: an icon, a line of text with an optional second line, and a trailing note. */
function Row(props: {
  icon: JSX.Element;
  label: string;
  detail?: string;
  /** The detail asks for the user, such as a missed run. */
  urgent?: boolean;
  trailing?: JSX.Element;
  onClick: () => void;
}) {
  return (
    <li>
      <button type="button" class="overview-row" onClick={() => props.onClick()}>
        <span class="overview-row-icon">{props.icon}</span>
        <span class="overview-row-text">
          <span>{props.label}</span>
          <Show when={props.detail}>
            {(detail) => (
              <small classList={{ 'overview-row-urgent': props.urgent }}>{detail()}</small>
            )}
          </Show>
        </span>
        {props.trailing}
      </button>
    </li>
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
  const newTask = () => {
    const projectId = props.projectId;
    withViewTransitionOffBoard(() => startProjectTask(projectId));
  };
  return (
    <Panel
      title="Open tasks"
      note={tasks().length ? String(tasks().length) : undefined}
      action={{ label: 'New task', run: newTask }}
    >
      <Show when={lanes().length} fallback={<p class="overview-note">No open tasks.</p>}>
        <For each={lanes()}>
          {(lane) => (
            <>
              <h4>{lane.title}</h4>
              <ul aria-label={lane.title}>
                <For each={lane.tasks}>
                  {(task) => (
                    <Row
                      icon={
                        <StatusDot
                          status={getTaskDotStatus(task.id)}
                          attention={getTaskAttentionState(task.id)}
                          taskId={task.id}
                        />
                      }
                      label={task.name}
                      // As the board opens it: minimized tasks come back, an asking pane gets focus.
                      onClick={() => openTask(task)}
                    />
                  )}
                </For>
              </ul>
            </>
          )}
        </For>
      </Show>
    </Panel>
  );
}

const chevron = () => <ChevronRightSmallIcon class="overview-row-chevron" />;

function PlanCard(props: { projectId: string }) {
  // Opens the board at once, as switchWorkspaceView does.
  const openPlan = () => {
    const projectId = props.projectId;
    withoutViewTransition(() => openKanban(projectId));
  };
  return (
    <Panel title="Plan" action={undefined}>
      <ul>
        <Row
          icon={<PlanIcon size={14} />}
          label="Plan"
          detail="Planned work, and Project chat to start and follow it"
          trailing={chevron()}
          onClick={openPlan}
        />
        <Row
          icon={<GitHubIcon size={14} />}
          label="GitHub issues"
          detail="Turn issues into tasks"
          trailing={chevron()}
          onClick={() => openGitHubIssues(props.projectId)}
        />
      </ul>
    </Panel>
  );
}

function MemoryCard(props: { memory: ProjectMemory }) {
  const entries = () => props.memory.current()?.entries ?? [];
  const active = () => entries().filter((entry) => entry.status === 'active').length;
  const proposed = () => entries().filter((entry) => entry.status === 'proposed');
  const note = () => {
    const parts = active() ? [`${active()} active`] : [];
    if (proposed().length) parts.push(`${proposed().length} to review`);
    return parts.join(', ') || undefined;
  };
  const openMemory = () => setLibraryView('memory');
  return (
    <Panel
      title="Memory"
      note={note()}
      action={{ label: proposed().length ? 'Review proposals' : 'Open memory', run: openMemory }}
    >
      {/* Nothing while the memory is read, so the explanation never flashes by. */}
      <Show
        when={proposed().length}
        fallback={
          <Show
            when={!props.memory.view.error}
            fallback={<p class="overview-note library-error">Could not read the memory.</p>}
          >
            <Show when={props.memory.current()}>
              <p class="overview-note">
                Review changes to the brief, decisions and facts before sharing them with new tasks.
              </p>
            </Show>
          </Show>
        }
      >
        <ul aria-label="To review">
          <For each={proposed().slice(0, PROPOSAL_LIMIT)}>
            {(entry) => (
              <Row
                icon={<span class="overview-row-dot" />}
                label={entry.summary || entry.text}
                detail={entry.source.kind === 'agent' ? `From ${entry.source.taskName}` : undefined}
                onClick={openMemory}
              />
            )}
          </For>
        </ul>
      </Show>
    </Panel>
  );
}

function scheduleStatus(missedAt: string | undefined, label: string): string {
  return missedAt ? `Missed ${timeFormat.format(new Date(missedAt))}` : label;
}

function SchedulesCard(props: { project: Project }) {
  const schedules = () => props.project.schedules ?? [];
  const openSchedules = () => setLibraryView('schedules');
  return (
    <Panel title="Schedules" action={{ label: 'Open schedules', run: openSchedules }}>
      <Show
        when={schedules().length}
        fallback={
          <p class="overview-note">
            Nothing scheduled. A schedule starts a task from the same prompt at set times.
          </p>
        }
      >
        <ul aria-label="Schedules">
          <For each={schedules()}>
            {(schedule) => (
              <Row
                icon={<ClockIcon size={14} />}
                label={schedule.name}
                detail={scheduleStatus(schedule.missedAt, nextRunLabel(schedule))}
                urgent={!!schedule.missedAt}
                onClick={openSchedules}
              />
            )}
          </For>
        </ul>
      </Show>
    </Panel>
  );
}

function OutcomeIcon(props: { outcome: LibraryOutcome }) {
  return (
    <Show
      when={props.outcome === 'merged'}
      fallback={props.outcome === 'nothing' ? <MinusIcon size={14} /> : <CloseThinIcon size={14} />}
    >
      <GitMergeIcon size={14} />
    </Show>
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
    <Panel
      title="Recently finished"
      action={{ label: 'Open History', run: () => setLibraryView('tasks') }}
    >
      <Show
        when={!entries.error}
        fallback={<p class="overview-note library-error">Could not read History.</p>}
      >
        {/* Nothing until the list arrives, so the empty note never flashes by. */}
        <Show when={loaded()}>
          {(list) => (
            <Show
              when={list().length}
              fallback={
                <p class="overview-note">Tasks you close or merge in this project appear here.</p>
              }
            >
              <ul aria-label="Recently finished">
                <For each={list().slice(0, RECENT_LIMIT)}>
                  {(entry) => (
                    <Row
                      icon={<OutcomeIcon outcome={entry.outcome} />}
                      label={entry.name}
                      trailing={
                        <small class="overview-row-trailing">
                          {outcomeLabel(entry.outcome)} · {dateFormat.format(entry.closedAt)}
                        </small>
                      }
                      onClick={() => openLibraryEntry(entry.id)}
                    />
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </Show>
    </Panel>
  );
}
