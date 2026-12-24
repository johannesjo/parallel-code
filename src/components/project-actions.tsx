import { Show, createSignal, type JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { ImportableWorktree } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { openLibrary } from '../store/library-page';
import { isProjectMissing, pickAndAddProject, showNotification, store } from '../store/store';
import type { Project } from '../store/types';
import { EditProjectDialog } from './EditProjectDialog';
import { ImportWorktreesDialog } from './ImportWorktreesDialog';
import { ProjectMenu, menuPointFor } from './project-menu';
import { RemoveProjectConfirm } from './RemoveProjectConfirm';

export interface ProjectActions {
  /** Opens the project's page, or its menu when its folder is missing. */
  open: (project: Project, event: MouseEvent | undefined, element: Element | null) => void;
  /** Opens the project's menu at the pointer, or below `element` when the keyboard asked. */
  openMenu: (project: Project, event: MouseEvent | undefined, element: Element | null) => void;
  menuProjectId: () => string | undefined;
  /** Asks for a folder and links it; one with worktrees of its own offers to import them. */
  addProject: () => Promise<void>;
  /** The menu and the dialogs; render it once. */
  Dialogs: () => JSX.Element;
}

/** What a project can do from the sidebar and from its narrow strip. */
export function createProjectActions(): ProjectActions {
  const [menu, setMenu] = createSignal<{ project: Project; at: { x: number; y: number } } | null>(
    null,
  );
  const [editing, setEditing] = createSignal<Project | null>(null);
  const [removing, setRemoving] = createSignal<string | null>(null);
  const [importing, setImporting] = createSignal<{
    project: Project;
    candidates: ImportableWorktree[];
  } | null>(null);

  const openMenu: ProjectActions['openMenu'] = (project, event, element) => {
    setMenu({ project, at: menuPointFor(event, element) });
  };

  async function offerExistingWorktrees(projectId: string): Promise<void> {
    const project = store.projects.find((entry) => entry.id === projectId);
    if (!project || project.isGitRepo === false) return;
    try {
      const candidates = await invoke<ImportableWorktree[]>(IPC.ListImportableWorktrees, {
        projectRoot: project.path,
      });
      if (candidates.length > 0) setImporting({ project, candidates });
    } catch (err) {
      const reason = errMessage(err);
      warn('sidebar', 'Could not scan for existing worktrees', { projectId, err: reason });
      showNotification(`Couldn't scan existing worktrees: ${reason}`, { tone: 'error' });
    }
  }

  return {
    openMenu,
    open: (project, event, element) => {
      if (isProjectMissing(project.id)) openMenu(project, event, element);
      else openLibrary(project.id, 'threads');
    },
    menuProjectId: () => menu()?.project.id,
    addProject: async () => {
      const projectId = await pickAndAddProject();
      if (projectId) await offerExistingWorktrees(projectId);
    },
    Dialogs: () => (
      <>
        <Show when={menu()}>
          {(open) => (
            <ProjectMenu
              project={open().project}
              at={open().at}
              dialogs={{ editSettings: setEditing, remove: setRemoving }}
              onClose={() => setMenu(null)}
            />
          )}
        </Show>
        <EditProjectDialog project={editing()} onClose={() => setEditing(null)} />
        <ImportWorktreesDialog
          open={importing() !== null}
          project={importing()?.project ?? null}
          initialCandidates={importing()?.candidates ?? null}
          onClose={() => setImporting(null)}
        />
        <RemoveProjectConfirm projectId={removing()} onDone={() => setRemoving(null)} />
      </>
    ),
  };
}
