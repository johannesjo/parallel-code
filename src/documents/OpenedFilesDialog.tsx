import { For, Show, createMemo, createSignal, createUniqueId } from 'solid-js';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Dialog } from '../components/Dialog';
import { DialogCloseButton } from '../components/DialogCloseButton';
import { DialogFooter } from '../components/DialogFooter';
import { TrashIcon } from '../components/icons';
import { removeProjectAndHiddenAgents } from '../components/RemoveProjectConfirm';
import { errMessage, warn } from '../lib/log';
import { abbreviateHomePath } from '../lib/path';
import { formatRelativeAge } from '../lib/relativeAge';
import { openedFiles } from '../store/projects';
import type { Project } from '../store/types';
import { openDocumentWorkspace } from './store';
import './opened-files-dialog.css';

/** The folder of the original file, so same-named files stay apart. */
function sourceFolder(project: Project): string {
  const source = project.quickEditSource ?? '';
  return abbreviateHomePath(
    source.slice(0, Math.max(source.lastIndexOf('/'), source.lastIndexOf('\\'))),
  );
}

function matches(project: Project, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return (
    !needle || `${project.documentPath} ${project.quickEditSource}`.toLowerCase().includes(needle)
  );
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

/**
 * Files opened from a task and kept because they hold work (comments, versions,
 * an agent conversation). Listed here, not under Projects, so they don't crowd it.
 */
export function OpenedFilesDialog(props: { open: boolean; onClose: () => void }) {
  const titleId = createUniqueId();
  const [query, setQuery] = createSignal('');
  const [confirmAll, setConfirmAll] = createSignal(false);
  const shown = createMemo(() => openedFiles().filter((p) => matches(p, query())));
  const now = () => Date.now();

  function open(project: Project): void {
    props.onClose();
    void openDocumentWorkspace(project.id);
  }

  function removeShown(): void {
    for (const project of shown()) forget(project);
    setConfirmAll(false);
    setQuery('');
  }

  return (
    <>
      <Dialog open={props.open} onClose={props.onClose} labelledBy={titleId} width="520px">
        <header class="opened-files-header">
          <div>
            <h2 id={titleId} class="opened-files-title">
              Opened files
            </h2>
            <p class="opened-files-subtitle">
              Files you opened from a task and kept: they hold comments, versions or an agent
              conversation.
            </p>
          </div>
          <DialogCloseButton label="Close opened files" onClick={() => props.onClose()} />
        </header>

        <input
          type="search"
          class="input-field opened-files-search"
          placeholder="Filter by name or folder"
          aria-label="Filter opened files"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />

        <ul class="opened-files-list">
          <For each={shown()}>
            {(project) => (
              <li class="opened-files-row">
                <button
                  type="button"
                  class="opened-files-open"
                  title={abbreviateHomePath(project.quickEditSource ?? '')}
                  onClick={() => open(project)}
                >
                  <span class="opened-files-name">{project.documentPath}</span>
                  <span class="opened-files-folder">{sourceFolder(project)}</span>
                </button>
                <span class="opened-files-age">
                  {project.quickEditOpenedAt
                    ? formatRelativeAge(project.quickEditOpenedAt, now())
                    : ''}
                </span>
                <button
                  type="button"
                  class="icon-btn opened-files-remove"
                  aria-label={`Remove ${project.documentPath} from opened files`}
                  title="Remove from this list; opening the file again brings back its comments and versions"
                  onClick={() => forget(project)}
                >
                  <TrashIcon size={13} />
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={shown().length === 0}>
          <p class="opened-files-empty">
            {openedFiles().length === 0 ? 'No kept files.' : 'No file matches.'}
          </p>
        </Show>

        <DialogFooter>
          <button
            type="button"
            class="btn-secondary"
            disabled={shown().length === 0}
            onClick={() => setConfirmAll(true)}
          >
            {query().trim() ? `Remove ${shown().length} shown` : 'Remove all'}
          </button>
        </DialogFooter>
      </Dialog>
      <ConfirmDialog
        open={confirmAll()}
        title={`Remove ${shown().length} ${shown().length === 1 ? 'file' : 'files'} from this list?`}
        message="Their comments and versions stay on disk and come back if you open the same file again."
        confirmLabel="Remove"
        zIndex={1100}
        onConfirm={removeShown}
        onCancel={() => setConfirmAll(false)}
      />
    </>
  );
}
