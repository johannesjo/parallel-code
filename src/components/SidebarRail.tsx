import { For, Show, createMemo, onCleanup } from 'solid-js';
import { mod } from '../lib/platform';
import { projectInitials } from '../lib/project-initials';
import { leaveSidebar } from '../store/focus';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { isDocumentProject } from '../store/projects';
import { computeNeedsYou, needsYouByProject } from '../store/sidebar-attention';
import { orderedProjects } from '../store/sidebar-order';
import { projectOnScreen } from '../store/sidebar-tree';
import { setTaskProjectFilter, store, toggleNewTaskPanel } from '../store/store';
import { taskProjectFilter } from '../store/task-project-filter';
import { needYouLabel } from '../store/waiting-threads';
import { createWaitingOpener } from './AttentionTray';
import { FilterIcon, FolderIcon, PlusLargeIcon } from './icons';
import { createProjectActions } from './project-actions';
import { ProjectSwatch } from './ProjectSwatch';
import './sidebar.css';

/**
 * The narrow strip in place of the sidebar: a new task, the projects, and how much waits on the
 * user, so putting the sidebar away does not hide that.
 */
export function SidebarRail() {
  const actions = createProjectActions();
  const waiting = createWaitingOpener();
  const entries = createMemo(() => (store.sidebarNeedsInputFirst ? computeNeedsYou() : []));
  const waitingByProject = createMemo(() => needsYouByProject(computeNeedsYou()));
  const projects = createMemo(() =>
    orderedProjects().filter(
      (project) => !isDocumentProject(project) && [null, project.id].includes(taskProjectFilter()),
    ),
  );
  let rail!: HTMLElement;
  onCleanup(() => leaveSidebar(rail));

  let lastOpened: string | undefined;
  /** The longest wait first; each further click moves on to the next one. */
  function openNextWaiting(): void {
    const list = entries();
    const last = list.findIndex((entry) => entry.key === lastOpened);
    const from = last < 0 ? list.findIndex((e) => e.taskId === store.activeTaskId) : last;
    const next = list[(from + 1) % list.length];
    if (!next) return;
    lastOpened = next.key;
    waiting.open(next);
  }

  return (
    <nav ref={rail} class="sidebar-rail" aria-label="Projects">
      <Show
        when={store.projects.length > 0}
        fallback={
          <button
            type="button"
            title="Add project"
            aria-label="Add project"
            onClick={() => void actions.addProject()}
          >
            <FolderIcon size={16} />
          </button>
        }
      >
        <button
          type="button"
          title={`New task (${mod}+N)`}
          aria-label="New task"
          onClick={() => withViewTransitionOffBoard(() => toggleNewTaskPanel(true))}
        >
          <PlusLargeIcon size={16} />
        </button>
      </Show>
      <div class="sidebar-rail-projects">
        <For each={projects()}>
          {(project) => {
            const waits = () => waitingByProject().get(project.id) ?? 0;
            const label = () =>
              waits() ? `${project.name}: ${needYouLabel(waits())}` : project.name;
            return (
              <button
                type="button"
                title={label()}
                aria-label={label()}
                aria-current={projectOnScreen(project.id) ? 'page' : undefined}
                onClick={(e) => actions.open(project, e, e.currentTarget)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  actions.openMenu(project, e, e.currentTarget);
                }}
              >
                <Show
                  when={project.icon}
                  fallback={
                    <span class="sidebar-rail-tile" style={{ '--tile': project.color }}>
                      {projectInitials(project.name)}
                    </span>
                  }
                >
                  <ProjectSwatch color={project.color} icon={project.icon} size={16} />
                </Show>
                <Show when={waits() > 0}>
                  <span class="sidebar-rail-dot" aria-hidden="true" />
                </Show>
              </button>
            );
          }}
        </For>
        <Show when={taskProjectFilter()}>
          <button
            type="button"
            title="Show all projects"
            aria-label="Show all projects"
            onClick={() => setTaskProjectFilter(null)}
          >
            <FilterIcon size={16} />
          </button>
        </Show>
      </div>
      <Show when={entries().length > 0}>
        <button
          type="button"
          class="sidebar-rail-waiting"
          title={`${needYouLabel(entries().length)}: open the next one`}
          aria-label={`${needYouLabel(entries().length)}: open the next one`}
          onClick={openNextWaiting}
        >
          {entries().length}
        </button>
      </Show>
      <waiting.ReviewDialog />
      <actions.Dialogs />
    </nav>
  );
}
