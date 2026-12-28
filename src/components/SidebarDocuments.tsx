import { Index, Show, createMemo, createSignal, createUniqueId, onCleanup } from 'solid-js';
import { documentTaskFor } from '../documents/document-task';
import {
  documentEntries,
  folderDocumentPaths,
  forgetFolderDocument,
  type DocumentEntry,
} from '../documents/document-list';
import {
  closeDocumentWorkspace,
  documentStore,
  openDocumentWorkspace,
  openQuickEdit,
} from '../documents/store';
import { documentAgentTaskId } from '../documents/task-id';
import { openDialog } from '../lib/dialog';
import { errMessage, warn } from '../lib/log';
import { abbreviateHomePath } from '../lib/path';
import { formatRelativeAge } from '../lib/relativeAge';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { setDocumentsCollapsed } from '../store/ui';
import { boardNow, useBoardClock } from '../store/task-state';
import { ConfirmDialog } from './ConfirmDialog';
import { DocStatusGlyph, heldDocState } from './DocStatusGlyph';
import { DocumentIcon, TrashIcon } from './icons';
import { removeProjectAndHiddenAgents } from './RemoveProjectConfirm';
import { FoldChevron } from './SidebarFold';
import './sidebar-documents.css';

/** `docs/spec.md` → `spec.md`: where it lives shows on hover. */
const fileName = (entry: DocumentEntry) => entry.documentPath.split(/[\\/]/).pop() ?? '';

/** Hover text: where the file lives and which task's terminal it uses. */
function rowTitle(entry: DocumentEntry): string {
  const where = abbreviateHomePath(entry.filePath);
  const task = documentTaskFor(entry.project);
  return task ? `${where}\nUses the terminal of ${task.name}` : where;
}

function shows(entry: DocumentEntry): boolean {
  return (
    documentStore.projectId === entry.project.id &&
    documentStore.documentPath === entry.documentPath
  );
}

/**
 * Removing keeps everything on disk. A quick edit's copy comes back with its
 * history when the same file opens again; an older document project's folder is never touched.
 */
function forget(entry: DocumentEntry): void {
  // A shown file would be listed again as soon as the workspace re-reads it.
  if (shows(entry)) closeDocumentWorkspace();
  if (forgetFolderDocument(entry.project, entry.documentPath)) return;
  removeProjectAndHiddenAgents(entry.project.id, false).catch((err: unknown) =>
    warn('documents', 'Could not remove a document', {
      projectId: entry.project.id,
      err: errMessage(err),
    }),
  );
}

function removeMessage(entry: DocumentEntry): string {
  const name = fileName(entry);
  // A quick edit's copy is found by the file's path, so opening the file again brings it back.
  if (entry.project.quickEditSource)
    return `Comments and versions of ${name} stay on disk and come back if you open the same file again.`;
  const folder = abbreviateHomePath(entry.project.path);
  // Once unlisted, the + menu and tasks reach the file as a quick edit; the folder's other documents still reach it.
  if (folderDocumentPaths(entry.project).length > 1)
    return `${name} stays in ${folder} with its comments and Git history; open it from the folder's other documents to see them again.`;
  // The last file of an older document project takes the project, and with it the comments shown here.
  return `${name} stays in ${folder} with its Git history. Opening it again here starts a new history, without its comments.`;
}

/** Picks a Markdown or HTML file and opens it as a document, listed here from then on. */
export async function pickAndOpenDocument(): Promise<void> {
  const picked = await openDialog({ documents: true });
  if (typeof picked !== 'string') return;
  await openQuickEdit(picked).catch((err: unknown) =>
    showNotification(`Could not open ${picked}: ${errMessage(err)}`, { tone: 'error' }),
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

function isActive(entry: DocumentEntry): boolean {
  return (
    store.activeDocumentProjectId === entry.project.id &&
    store.activeTaskId === documentAgentTaskId(entry.project.id) &&
    // A quick edit's copy holds its file alone; an older project's folder holds several.
    (!!entry.project.quickEditSource || documentStore.documentPath === entry.documentPath)
  );
}

/** What the agent of a document is up to, unless nothing. */
function glyphState(entry: DocumentEntry) {
  const state = entry.primary && heldDocState(entry.project.id);
  return state && state !== 'none' && state !== 'idle' ? state : undefined;
}

/**
 * Every document with work of its own, newest first, wherever its file lives:
 * files opened from a task or with the sidebar's +, and the documents of older versions'
 * document projects, which open from their own folder. Listed only once there is one.
 */
export function SidebarDocuments() {
  const headingId = createUniqueId();
  const listId = createUniqueId();
  // Rows show only the file name, so files of the same name also show their folder.
  const repeatedNames = createMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const entry of documentEntries()) {
      const name = fileName(entry);
      if (seen.has(name)) repeated.add(name);
      seen.add(name);
    }
    return repeated;
  });
  const [pending, setPending] = createSignal<DocumentEntry | null>(null);
  const pendingMessage = () => {
    const entry = pending();
    return entry ? removeMessage(entry) : '';
  };

  return (
    <Show when={store.documentWorkspacesEnabled}>
      <Show when={documentEntries().length > 0}>
        <section class="sidebar-group sidebar-documents" aria-labelledby={headingId}>
          <h2 id={headingId} class="sidebar-documents-heading">
            <button
              type="button"
              aria-expanded={!store.documentsCollapsed}
              aria-controls={listId}
              title={store.documentsCollapsed ? 'Show documents' : 'Hide documents'}
              onClick={() => setDocumentsCollapsed(!store.documentsCollapsed)}
            >
              <span class="project-fold">
                <FoldChevron open={!store.documentsCollapsed} />
              </span>
              <span class="sidebar-documents-title">Documents</span>
              <Show when={store.documentsCollapsed}>
                <span class="project-row-meta">{documentEntries().length}</span>
              </Show>
            </button>
          </h2>
          {/* By position, so a row keeps its element (and focus) while the list reorders. */}
          <ul id={listId} class="sidebar-documents-list" hidden={store.documentsCollapsed}>
            <Index each={documentEntries()}>
              {(entry) => (
                <li class="sidebar-documents-row">
                  <button
                    type="button"
                    class="task-item sidebar-documents-open"
                    aria-current={isActive(entry()) ? 'true' : undefined}
                    title={rowTitle(entry())}
                    onClick={() =>
                      void openDocumentWorkspace(entry().project.id, {
                        documentPath: entry().documentPath,
                      })
                    }
                  >
                    <span class="sidebar-lane">
                      <Show when={glyphState(entry())} fallback={<DocumentIcon size={12} />}>
                        {(state) => <DocStatusGlyph state={state()} />}
                      </Show>
                    </span>
                    <span class="sidebar-documents-name">
                      {fileName(entry())}
                      <Show when={repeatedNames().has(fileName(entry()))}>
                        <small>{entry().filePath.split(/[\\/]/).at(-2) || '/'}</small>
                      </Show>
                    </span>
                    <OpenedAge
                      at={entry().primary ? entry().project.quickEditOpenedAt : undefined}
                    />
                  </button>
                  <button
                    type="button"
                    class="icon-btn sidebar-documents-remove"
                    aria-label={`Remove ${fileName(entry())}`}
                    title="Remove from this list; the file and its folder stay as they are"
                    onClick={() => setPending(entry())}
                  >
                    <TrashIcon size={12} />
                  </button>
                </li>
              )}
            </Index>
          </ul>
        </section>
      </Show>
      <ConfirmDialog
        open={pending() !== null}
        title="Remove this document from the list?"
        message={pendingMessage()}
        confirmLabel="Remove"
        onConfirm={() => {
          const entry = pending();
          setPending(null);
          if (entry) forget(entry);
        }}
        onCancel={() => setPending(null)}
      />
    </Show>
  );
}
