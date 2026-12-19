import { Show } from 'solid-js';
import { Dialog } from '../components/Dialog';

/** Confirms replacing every tracked change with the last saved version. */
export function RestoreVersionDialog(props: {
  open: boolean;
  busy: boolean;
  quickEditSource?: string;
  onClose: () => void;
  onRestore: () => void;
}) {
  return (
    <Dialog
      open={props.open}
      width="440px"
      labelledBy="docws-uncommitted-title"
      describedBy="docws-uncommitted-description"
      onClose={() => {
        if (!props.busy) props.onClose();
      }}
    >
      <h2 id="docws-uncommitted-title" class="docws-dialog-title">
        Restore the last saved version?
      </h2>
      <p id="docws-uncommitted-description" class="docws-dialog-message">
        This replaces all tracked file changes in this project with the last saved version. Changes
        since that version will be lost. This cannot be undone.
        <Show when={props.quickEditSource}>
          {(source) => <> The original at {source()} is restored to that version too.</>}
        </Show>
      </p>
      <div class="docws-dialog-actions">
        <button
          type="button"
          class="docws-btn"
          disabled={props.busy}
          autofocus
          onClick={() => props.onClose()}
        >
          Cancel
        </button>
        <button
          type="button"
          class="docws-btn docws-btn-danger"
          disabled={props.busy}
          onClick={() => props.onRestore()}
        >
          <Show when={props.busy}>
            <span class="inline-spinner" aria-hidden="true" />
          </Show>
          Restore last version
        </button>
      </div>
    </Dialog>
  );
}
