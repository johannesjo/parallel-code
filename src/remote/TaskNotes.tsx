// The Notes tab of a task: the desktop's notes, edited here as a draft that survives a reload.

import { Show, batch, createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import type { RemoteTaskNotes } from '../../electron/remote/protocol';
import { ApiError, fetchNotes, saveNotes } from './api';
import { clearPairedToken } from './auth';
import { NotesConflict } from './NotesConflict';
import { readLocal, writeLocal } from './storage';
import { status, viewOnly } from './ws';

interface TaskNotesOptions {
  /** Names the stored draft; the notes do not follow a change of it. */
  agentId: string;
  taskId: () => string | undefined;
  /** Whether the tab is open: the notes load then. */
  shown: () => boolean;
  onNeedsPairing: () => void;
}

export type TaskNotes = ReturnType<typeof createTaskNotes>;

/** The notes of one task, held outside the tab so that they outlive a switch to another one. */
export function createTaskNotes(options: TaskNotesOptions) {
  const key = `notes:${options.agentId}`;
  const [text, setText] = createSignal(readLocal(key));
  const [dirty, setDirty] = createSignal(readLocal(`${key}:dirty`) === 'true');
  // The desktop's version of the notes the text was edited from. Drafts kept by an older page
  // have none, and save without the check.
  const [base, setBase] = createSignal(readLocal(`${key}:base`) || undefined);
  const [newer, setNewer] = createSignal<RemoteTaskNotes>();
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal('');
  const [saved, setSaved] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  createEffect(() => {
    if (!dirty()) return;
    writeLocal(key, text());
    writeLocal(`${key}:dirty`, 'true');
    writeLocal(`${key}:base`, base() ?? '');
  });

  createEffect(() => {
    const id = options.taskId();
    if (!options.shown() || !id || untrack(dirty)) return;
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    setLoading(true);
    setError('');
    fetchNotes(id)
      .then((loaded) => {
        if (!cancelled && !untrack(dirty)) showDesktop(loaded);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load notes');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
  });

  function clearDraft() {
    setDirty(false);
    for (const name of [key, `${key}:dirty`, `${key}:base`]) writeLocal(name, '');
  }

  function showDesktop(desktop: RemoteTaskNotes) {
    batch(() => {
      setText(desktop.notes);
      setBase(desktop.version);
      setNewer();
      clearDraft();
    });
  }

  function edit(value: string) {
    setText(value);
    setDirty(true);
    setSaved(false);
  }

  // Also runs after the user left the task, as the stored draft is done with then too. They may
  // be back by now and have typed more, which only the stored draft tells.
  function settleSave(sent: string, version: string) {
    setNewer();
    setBase(version);
    if ((disposed ? readLocal(key) : text()) === sent) {
      clearDraft();
      setSaved(true);
    } else writeLocal(`${key}:base`, version);
  }

  function failSave(err: unknown) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      clearPairedToken();
      options.onNeedsPairing();
    } else setError(err instanceof Error ? err.message : 'Could not save notes');
  }

  async function save(from = base()) {
    const id = options.taskId();
    if (!id || saving()) return;
    if (viewOnly()) return options.onNeedsPairing();
    const sent = text();
    setSaving(true);
    setError('');
    try {
      const result = await saveNotes(id, sent, from);
      if (result.saved) settleSave(sent, result.version);
      else setNewer(result.desktop);
    } catch (err) {
      if (!disposed) failSave(err);
    } finally {
      setSaving(false);
    }
  }

  /** Text typed over notes that never loaded would replace them unseen. */
  const editable = () => !loading() && (dirty() || base() !== undefined);

  return { text, dirty, newer, loading, saving, error, saved, editable, edit, save, showDesktop };
}

export function NotesView(props: { notes: TaskNotes }) {
  const placeholder = () => {
    if (props.notes.loading()) return 'Loading notes…';
    return props.notes.editable() ? 'Keep context for this task…' : '';
  };
  return (
    <div class="mobile-scroll mobile-notes">
      <Show when={props.notes.error()}>
        <p class="mobile-error" role="alert">
          {props.notes.error()}
        </p>
      </Show>
      <Show when={props.notes.newer()}>
        {(newer) => (
          <NotesConflict
            desktopNotes={newer().notes}
            busy={props.notes.saving()}
            onUseDesktop={() => props.notes.showDesktop(newer())}
            onReplace={() => void props.notes.save(newer().version)}
          />
        )}
      </Show>
      <label class="muted" for="task-notes">
        Task notes
      </label>
      <p class="muted">Keep context here. Saving notes won’t send a message to the agent.</p>
      <textarea
        id="task-notes"
        class="mobile-input"
        rows={12}
        value={props.notes.text()}
        disabled={!props.notes.editable()}
        onInput={(e) => props.notes.edit(e.currentTarget.value)}
        placeholder={placeholder()}
      />
    </div>
  );
}

export function NotesFooter(props: { notes: TaskNotes }) {
  const state = () => {
    if (props.notes.saved()) return 'Saved to your computer';
    return props.notes.dirty() ? 'Draft saved on this phone' : '';
  };
  const action = () => {
    if (props.notes.saving()) return 'Saving…';
    return viewOnly() ? 'Enable replies' : 'Save notes';
  };
  return (
    <footer class="mobile-footer mobile-notes-footer">
      <span class="muted" role="status">
        {state()}
      </span>
      <button
        class="mobile-button primary"
        disabled={
          props.notes.saving() ||
          props.notes.loading() ||
          (!viewOnly() && !props.notes.dirty()) ||
          status() !== 'connected'
        }
        onClick={() => void props.notes.save()}
      >
        {action()}
      </button>
    </footer>
  );
}
