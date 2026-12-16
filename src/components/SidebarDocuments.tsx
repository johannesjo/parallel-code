import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js';
import { documentTaskFor } from '../documents/document-task';
import { openDocumentWorkspace } from '../documents/store';
import { documentAgentTaskId } from '../documents/task-id';
import { errMessage, warn } from '../lib/log';
import { abbreviateHomePath } from '../lib/path';
import { formatRelativeAge } from '../lib/relativeAge';
import { store } from '../store/core';
import { openedFiles } from '../store/projects';
import type { Project } from '../store/types';
import { boardNow, useBoardClock } from './board/task-state';
import { ConfirmDialog } from './ConfirmDialog';
import { DocStatusGlyph, heldDocState } from './DocStatusGlyph';
import { TrashIcon } from './icons';
import { removeProjectAndHiddenAgents } from './RemoveProjectConfirm';
import './sidebar-documents.css';

/** Hover text: where the file lives and which task's terminal it uses. */
function rowTitle(project: Project): string {
  const where = abbreviateHomePath(project.quickEditSource ?? '');
  const task = documentTaskFor(project);
  return task ? `${where}\nUses the terminal of ${task.name}` : where;
}

/** Removing keeps the copy on disk: opening the same file again lists it with its history. */
function forget(project: Project): void {
  removeProjectAndHiddenAgents(project.id, false).catch((err: unknown) =>
    warn('documents', 'Could not remove an opened file', {
      projectId: project.id,
      err: errMessage(err),
    }),
  );
}

/** "5m" that keeps up while the row is on screen. */
function OpenedAge(props: { at: number | undefined }) {
  onCleanup(useBoardClock());
  return (
    <span class="sidebar-documents-age">
      {props.at ? formatRelativeAge(props.at, boardNow()) : ''}
    </span>
  );
}

function isActive(project: Project): boolean {
  return (
    store.activeDocumentProjectId === project.id &&
    store.activeTaskId === documentAgentTaskId(project.id)
  );
}

/**
 * Files opened from a task and kept because they hold work (comments, versions,
 * an agent conversation), newest first. Document projects stay under Projects.
 */
export function SidebarDocuments() {
  const headingId = createUniqueId();
  const files = createMemo(openedFiles);
  const duplicates = createMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const { documentPath } of files()) {
      if (!documentPath) continue;
      if (seen.has(documentPath)) repeated.add(documentPath);
      seen.add(documentPath);
    }
    return repeated;
  });
  const [pending, setPending] = createSignal<Project | null>(null);

  return (
    <Show when={store.documentWorkspacesEnabled && files().length > 0}>
      <section class="sidebar-documents" aria-labelledby={headingId}>
        <h2 id={headingId} class="sidebar-documents-heading">
          Documents
        </h2>
        <ul class="sidebar-documents-list">
          <For each={files()}>
            {(project) => (
              <li class="sidebar-documents-row">
                <button
                  type="button"
                  class="task-item sidebar-documents-open"
                  aria-current={isActive(project) ? 'true' : undefined}
                  title={rowTitle(project)}
                  onClick={() => void openDocumentWorkspace(project.id)}
                >
                  <Show when={heldDocState(project.id)}>
                    {(state) => (
                      <Show when={!['none', 'idle'].includes(state())}>
                        <DocStatusGlyph state={state()} />
                      </Show>
                    )}
                  </Show>
                  <span class="sidebar-documents-name">
                    {project.documentPath}
                    <Show when={duplicates().has(project.documentPath ?? '')}>
                      <small>{project.quickEditSource?.split(/[\\/]/).at(-2) || '/'}</small>
                    </Show>
                  </span>
                  <OpenedAge at={project.quickEditOpenedAt} />
                </button>
                <button
                  type="button"
                  class="icon-btn sidebar-documents-remove"
                  aria-label={`Remove ${project.documentPath}`}
                  title="Forget this document's history; opening the file again brings it back"
                  onClick={() => setPending(project)}
                >
                  <TrashIcon size={12} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </section>
      <ConfirmDialog
        open={pending() !== null}
        title="Remove this document from the list?"
        message={`Comments and versions of ${pending()?.documentPath ?? 'this document'} stay on disk and come back if you open the same file again.`}
        confirmLabel="Remove"
        onConfirm={() => {
          const project = pending();
          setPending(null);
          if (project) forget(project);
        }}
        onCancel={() => setPending(null)}
      />
    </Show>
  );
}
