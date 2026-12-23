import { Show } from 'solid-js';
import { abbreviateHomePath } from '../lib/path';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { isDocumentProject } from '../store/projects';
import {
  isProjectMissing,
  setProjectTasksCollapsed,
  startProjectTask,
  store,
} from '../store/store';
import type { Project } from '../store/types';
import { needYouLabel } from '../store/waiting-threads';
import { FilterIcon, KebabIcon, PlusLargeIcon, StarIcon } from './icons';
import { IconButton } from './IconButton';
import type { ProjectActions } from './project-actions';
import { filterLabel, toggleProjectFilter } from './project-menu';
import { ProjectSwatch } from './ProjectSwatch';
import { FoldChevron } from './SidebarFold';

export const projectRowId = (projectId: string) => `sidebar-project-${projectId}`;
export const projectTasksId = (projectId: string) => `sidebar-project-tasks-${projectId}`;

/** Whether a page of the project covers the workspace: its own, its issues or its plan. */
export function projectOnScreen(projectId: string): boolean {
  if (store.libraryProjectId || store.githubIssuesProjectId)
    return store.libraryProjectId === projectId || store.githubIssuesProjectId === projectId;
  return store.boardView && store.kanbanProjectId === projectId;
}

/**
 * A project in the sidebar's tree. The chevron folds its tasks, the name opens its page, and
 * the actions lie over the row's end while the pointer or the keyboard is on it, so the name
 * has the whole width until then and nothing moves.
 */
export function SidebarProjectRow(props: {
  project: Project;
  taskCount: number;
  /** Its tasks and Project chat that wait on the user. */
  waiting: number;
  actions: ProjectActions;
}) {
  let row: HTMLDivElement | undefined;
  const missing = () => isProjectMissing(props.project.id);
  const folded = () => props.taskCount > 0 && props.project.tasksCollapsed === true;
  // Folded, the row stands for its tasks; a Project chat that waits has no row at all.
  const waiting = () => (folded() || props.taskCount === 0 ? props.waiting : 0);
  const path = () => abbreviateHomePath(props.project.path);
  const canStartTask = () => !missing() && !isDocumentProject(props.project);

  return (
    <div
      class="project-row-item"
      classList={{ missing: missing() }}
      data-current={projectOnScreen(props.project.id) ? 'true' : undefined}
      data-kbd-focused={
        store.sidebarFocused && store.sidebarFocusedProjectId === props.project.id
          ? 'true'
          : undefined
      }
      onContextMenu={(e) => {
        e.preventDefault();
        props.actions.openMenu(props.project, e, row ?? null);
      }}
    >
      <Show when={props.taskCount > 0} fallback={<span class="project-fold" />}>
        <button
          type="button"
          class="project-fold"
          // The left and right arrows fold the row with the ring.
          tabIndex={-1}
          aria-expanded={!folded()}
          aria-controls={projectTasksId(props.project.id)}
          aria-label={`${folded() ? 'Show' : 'Hide'} ${props.project.name} tasks`}
          title={`${folded() ? 'Show' : 'Hide'} ${props.project.name} tasks`}
          onClick={() => setProjectTasksCollapsed(props.project.id, !folded())}
        >
          <FoldChevron open={!folded()} />
        </button>
      </Show>
      <div
        ref={row}
        role="button"
        tabIndex={0}
        id={projectRowId(props.project.id)}
        class="project-row"
        aria-haspopup={missing() ? 'menu' : undefined}
        aria-current={projectOnScreen(props.project.id) ? 'page' : undefined}
        title={missing() ? `Folder not found: ${path()}` : path()}
        onClick={(e) => props.actions.open(props.project, e, e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            if (props.taskCount === 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            setProjectTasksCollapsed(props.project.id, e.key === 'ArrowLeft');
            return;
          }
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          props.actions.open(props.project, undefined, e.currentTarget);
        }}
      >
        <span class="sidebar-lane">
          <ProjectSwatch color={props.project.color} icon={props.project.icon} size={8} />
        </span>
        <span class="project-row-name">{props.project.name}</span>
        <Show when={missing()}>
          <span class="project-row-alert">Folder not found</span>
        </Show>
        <span class="project-row-meta">
          <Show when={waiting() > 0}>
            <span class="project-row-alert">{needYouLabel(waiting())}</span>
          </Show>
          <Show when={folded()}>
            <span>{props.taskCount}</span>
          </Show>
          <Show when={props.project.favorite}>
            <span role="img" aria-label="Favorite">
              <StarIcon size={12} />
            </span>
          </Show>
        </span>
      </div>
      {/* Beside the row, not inside it: a button cannot hold another one. The menu has every
          action, so it is the keyboard's one stop here. */}
      <span class="project-row-actions">
        <Show when={canStartTask()}>
          <IconButton
            icon={<FilterIcon size={14} />}
            onClick={() => toggleProjectFilter(props.project)}
            title={filterLabel(props.project)}
            size="sm"
            tabIndex={-1}
          />
          <IconButton
            icon={<PlusLargeIcon size={14} />}
            onClick={() => {
              const { id } = props.project;
              withViewTransitionOffBoard(() => startProjectTask(id));
            }}
            title={`New task in ${props.project.name}`}
            size="sm"
            tabIndex={-1}
          />
        </Show>
        <IconButton
          icon={<KebabIcon size={14} />}
          onClick={(e) => props.actions.openMenu(props.project, e, row ?? null)}
          title={`${props.project.name} · Project actions`}
          size="sm"
          menuOpen={props.actions.menuProjectId() === props.project.id}
        />
      </span>
    </div>
  );
}
