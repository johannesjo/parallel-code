import { createEffect, createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { openDialog } from '../lib/dialog';
import { errMessage } from '../lib/log';
import { addDocumentProject, keepQuickEdit } from '../store/projects';
import { saveState } from '../store/persistence';
import { showNotification } from '../store/notification';
import type { Project } from '../store/types';
import { removeProjectAndHiddenAgents } from '../components/RemoveProjectConfirm';
import { Dialog } from '../components/Dialog';
import { EyeIcon, FolderIcon } from '../components/icons';
import { openDocumentWorkspace } from './store';
import { folderName, isAbsoluteFolder } from './add-project-plan';
import { blockEditIn } from './block-edit-state';
import { flushMarkdownEditor } from './markdown-editing';
import type { DocumentProjectSetup } from './types';

interface QuickEditChipProps {
  project: Project & { quickEditSource: string };
}

/**
 * Says the workspace is a quick edit, and moves it into a document project of
 * its own: the document is copied to a folder the user picks, the original
 * stays where it was, and the quick edit goes away. While the quick edit is
 * temporary (opened from a task, removed on leaving unless it holds work), the
 * chip says so and keeps it instead.
 */
export function QuickEditChip(props: QuickEditChipProps) {
  const [open, setOpen] = createSignal(false);
  const [folder, setFolder] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const canMove = () => isAbsoluteFolder(folder().trim()) && !busy();
  let folderInput: HTMLInputElement | undefined;

  // Picking the folder is the one thing this dialog asks for.
  createEffect(() => {
    if (open()) requestAnimationFrame(() => folderInput?.focus());
  });

  function close() {
    if (busy()) return;
    setOpen(false);
    setFolder('');
    setError('');
  }

  async function chooseFolder() {
    const selected = await openDialog({ directory: true, multiple: false });
    if (selected) setFolder(selected as string);
  }

  const temporary = () => props.project.quickEditTransient === true;

  async function keep() {
    keepQuickEdit(props.project.id);
    try {
      await saveState();
    } catch (err) {
      showNotification(`Kept for now, but could not save that: ${errMessage(err)}`);
    }
  }

  async function move() {
    if (!canMove()) return;
    const quick = props.project;
    const target = folder().trim();
    // The move copies the file as saved; an edit still open would stay behind
    // in the quick edit, which goes away.
    const doc = quick.documentPath;
    if (doc && blockEditIn(quick.path, doc)?.draft !== undefined) {
      setError('Save or cancel the block you are editing first.');
      return;
    }
    setBusy(true);
    setError('');
    let id: string;
    try {
      if (!(await flushMarkdownEditor()))
        throw new Error('Your edits could not be saved, so the document was not moved.');
      const setup = await invoke<DocumentProjectSetup>(IPC.ConvertQuickEdit, {
        projectRoot: quick.path,
        documentPath: quick.documentPath,
        folder: target,
      });
      id = addDocumentProject(folderName(target), target, setup.documentPath);
    } catch (err) {
      setError(errMessage(err));
      return;
    } finally {
      setBusy(false);
    }
    // The new project exists from here on; the quick edit goes even if opening it fails.
    close();
    try {
      await openDocumentWorkspace(id);
    } catch (err) {
      showNotification(`Created the project but could not open it: ${errMessage(err)}`);
    }
    try {
      await removeProjectAndHiddenAgents(quick.id, false);
    } catch (err) {
      showNotification(`Could not remove the quick edit: ${errMessage(err)}`);
    }
  }

  return (
    <>
      <button
        type="button"
        class="docws-head-chip docws-quick-edit"
        aria-haspopup={temporary() ? undefined : 'dialog'}
        aria-label={temporary() ? 'Temporary: keep it' : 'Quick edit'}
        title={
          temporary()
            ? `Opened from a task to read: ${props.project.quickEditSource}. It is removed when you ` +
              'leave, unless you comment, propose a change or save a version. Click to keep it ' +
              'under Opened files.'
            : `Quick edit of ${props.project.quickEditSource}. Click to move it to its own project.`
        }
        onClick={() => (temporary() ? void keep() : setOpen(true))}
      >
        {temporary() ? <EyeIcon size={12} /> : <FolderIcon size={12} />}
        {/* Both labels share one cell, so keeping it does not resize the chip and move the header. */}
        <span class="docws-quick-edit-label">
          <span aria-hidden={!temporary()}>
            Temporary <span class="docws-quick-edit-keep">· Keep</span>
          </span>
          <span aria-hidden={temporary()}>
            Quick edit <span class="docws-quick-edit-keep">· Move</span>
          </span>
        </span>
      </button>
      <Dialog open={open()} onClose={close} width="480px" labelledBy="docws-move-title">
        <h2 id="docws-move-title" class="docws-dialog-title">
          Move to its own project
        </h2>
        <p class="docws-dialog-message">
          Creates a document project in the folder below, with its own history, and copies{' '}
          {props.project.documentPath} into it. The folder is created if needed and must be outside
          any Git repository. The original at {props.project.quickEditSource} is left untouched and
          stops receiving changes.
        </p>
        <div style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
          <input
            class="docws-note"
            style={{ 'font-family': 'var(--font-mono)', 'font-size': '12px' }}
            ref={folderInput}
            aria-label="New project folder"
            placeholder="/path/to/new-folder"
            value={folder()}
            onInput={(e) => setFolder(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing) void move();
            }}
          />
          <button
            type="button"
            class="docws-btn"
            disabled={busy()}
            onClick={() => void chooseFolder()}
          >
            <FolderIcon size={14} />
            Browse…
          </button>
        </div>
        {/* Kept in the layout while empty, so an error does not push the buttons down. */}
        <span class="docws-error" role="alert" style={{ display: 'block', 'min-height': '1.4em' }}>
          {error()}
        </span>
        <div class="docws-dialog-actions">
          <button type="button" class="docws-btn" disabled={busy()} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            class="docws-btn docws-btn-primary"
            disabled={!canMove()}
            onClick={() => void move()}
          >
            {busy() ? 'Creating…' : 'Create project'}
          </button>
        </div>
      </Dialog>
    </>
  );
}
