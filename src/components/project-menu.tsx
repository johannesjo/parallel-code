import { openDocumentWorkspace } from '../documents/store';
import { withoutViewTransition } from '../lib/viewTransition';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { openGitHubIssues } from '../store/github';
import { openKanban } from '../store/kanban';
import { openLibrary } from '../store/library-page';
import { openProjectChat } from '../store/project-chat';
import { hasProjectChat } from '../store/project-page-chat';
import { isDocumentProject, setProjectFavorite } from '../store/projects';
import {
  isProjectMissing,
  setProjectTasksCollapsed,
  setTaskProjectFilter,
  startProjectTask,
  store,
} from '../store/store';
import { taskProjectFilter } from '../store/task-project-filter';
import type { Project } from '../store/types';
import { ContextMenu, menuSections, type MoreMenuItem } from './chat/MoreMenu';
import { openProjectFolder } from './open-folder';
import { confirmUnlinkProjectChat, UNLINK_PROJECT_CHAT_TITLE } from './unlink-project-chat';
import {
  BookmarkIcon,
  ClockIcon,
  DocumentIcon,
  FilterIcon,
  FolderIcon,
  GitHubIcon,
  HistoryIcon,
  InfoIcon,
  LinkIcon,
  PencilIcon,
  PlanIcon,
  PlusIcon,
  SparkleIcon,
  StarIcon,
  TrashIcon,
} from './icons';

/** Dialogs the menu opens; whoever renders the menu owns them. */
export interface ProjectMenuDialogs {
  editSettings: (project: Project) => void;
  remove: (projectId: string) => void;
}

export const filterLabel = (project: Project): string =>
  taskProjectFilter() === project.id ? 'Show all projects' : `Show only ${project.name}`;

/** Narrows the sidebar, tiles and board to the project, or takes that back. */
export function toggleProjectFilter(project: Project): void {
  const narrow = taskProjectFilter() !== project.id;
  // Its tasks are what the user asked to see.
  if (narrow) setProjectTasksCollapsed(project.id, false);
  setTaskProjectFilter(narrow ? project.id : null);
}

/** What starts work in the project or shows it as a whole. */
function startItems(project: Project): MoreMenuItem[] {
  return [
    {
      label: 'Project page',
      keywords: 'threads context overview',
      icon: <InfoIcon size={14} />,
      run: () => openLibrary(project.id, 'threads'),
    },
    {
      label: 'New task',
      keywords: 'create add start agent worktree',
      icon: <PlusIcon size={14} />,
      run: () => withViewTransitionOffBoard(() => startProjectTask(project.id)),
    },
    {
      label: filterLabel(project),
      keywords: 'filter tasks',
      icon: <FilterIcon size={14} />,
      run: () => toggleProjectFilter(project),
    },
  ];
}

function viewItems(project: Project): MoreMenuItem[] {
  return [
    {
      label: 'Plan',
      keywords: 'board kanban cards',
      icon: <PlanIcon size={14} />,
      // Opens the board at once, as switchWorkspaceView does.
      run: () => withoutViewTransition(() => openKanban(project.id)),
    },
    {
      label: 'Project chat',
      action: 'toggleProjectChat',
      icon: <SparkleIcon size={14} />,
      title: "The project's agent: plans on the board, starts tasks and follows up on them",
      // Opens Plan at once too, as switchWorkspaceView does the board.
      run: () => withoutViewTransition(() => void openProjectChat(project.id)),
    },
    {
      label: 'GitHub issues',
      action: 'toggleGitHubIssues',
      icon: <GitHubIcon size={14} />,
      run: () => openGitHubIssues(project.id),
    },
    {
      label: 'History',
      keywords: 'finished merged tasks',
      icon: <HistoryIcon size={14} />,
      run: () => openLibrary(project.id),
    },
    {
      label: 'Memory',
      keywords: 'notes',
      icon: <BookmarkIcon size={14} />,
      run: () => openLibrary(project.id, 'memory'),
    },
    {
      label: 'Schedules',
      keywords: 'recurring cron',
      icon: <ClockIcon size={14} />,
      run: () => openLibrary(project.id, 'schedules'),
    },
  ];
}

function favoriteItem(project: Project): MoreMenuItem {
  return {
    label: project.favorite ? 'Remove from favorites' : 'Add to favorites',
    keywords: 'star pin favourite',
    icon: <StarIcon size={14} />,
    title: 'Favorites come first in Projects, and their chats in the command palette',
    run: () => {
      const focused = document.activeElement;
      setProjectFavorite(project.id, !project.favorite);
      // The sidebar moves the project's row, and a moved element loses the focus
      // the closing menu has just given back to it.
      if (focused instanceof HTMLElement) focused.focus();
    },
  };
}

function openItem(project: Project): MoreMenuItem {
  return isDocumentProject(project)
    ? {
        label: 'Open workspace',
        icon: <DocumentIcon size={14} />,
        run: () => void openDocumentWorkspace(project.id),
      }
    : {
        label: store.editorCommand ? 'Open in editor' : 'Show in file manager',
        keywords: 'open folder',
        icon: <FolderIcon size={14} />,
        run: () => openProjectFolder(project.path),
      };
}

/**
 * What a project's menu offers: right-click on its sidebar row, or a click when its folder is
 * missing, which leaves only settings and removal.
 */
export function projectMenuItems(
  project: Project,
  folderMissing: boolean,
  dialogs: ProjectMenuDialogs,
): MoreMenuItem[] {
  return menuSections(
    ...(folderMissing || isDocumentProject(project)
      ? []
      : [startItems(project), viewItems(project)]),
    [
      ...(folderMissing ? [] : [openItem(project)]),
      // A favorite can be taken out even while its folder is missing.
      ...(isDocumentProject(project) || (folderMissing && !project.favorite)
        ? []
        : [favoriteItem(project)]),
      {
        label: 'Settings…',
        keywords: 'edit',
        icon: <PencilIcon size={14} />,
        run: () => dialogs.editSettings(project),
      },
    ],
    [
      ...(hasProjectChat(project.id)
        ? [
            {
              label: 'Unlink Project chat…',
              keywords: 'stop remove delete close agent',
              icon: <LinkIcon size={14} />,
              title: UNLINK_PROJECT_CHAT_TITLE,
              run: () => void confirmUnlinkProjectChat(project),
            },
          ]
        : []),
      {
        label: 'Remove project…',
        keywords: 'delete',
        icon: <TrashIcon size={14} />,
        run: () => dialogs.remove(project.id),
      },
    ],
  );
}

/** A project's menu opened at a point; shared by the sidebar rows and the task header chip. */
export function ProjectMenu(props: {
  project: Project;
  at: { x: number; y: number };
  dialogs: ProjectMenuDialogs;
  onClose: () => void;
}) {
  return (
    <ContextMenu
      items={projectMenuItems(props.project, isProjectMissing(props.project.id), props.dialogs)}
      at={props.at}
      label={`${props.project.name} actions`}
      onClose={props.onClose}
    />
  );
}

/** Where a click opened the menu; a keyboard click reports 0,0, so use the element's foot. */
export function menuPointFor(event: MouseEvent | undefined, element: Element | null) {
  if (event && (event.clientX || event.clientY)) return { x: event.clientX, y: event.clientY };
  const rect = element?.getBoundingClientRect();
  return { x: rect?.left ?? 0, y: rect?.bottom ?? 0 };
}
