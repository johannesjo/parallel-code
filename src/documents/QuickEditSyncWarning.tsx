import { Show, createSignal } from 'solid-js';
import { store } from '../store/core';
import { documentStore, retryQuickEditSync } from './store';

/**
 * Says a quick edit is writing to its local copy because the original could
 * not be updated, with Retry. It rests at the foot of the column, so the prose
 * above it stays where it is when it comes and goes.
 */
export function QuickEditSyncWarning() {
  const [retrying, setRetrying] = createSignal(false);
  return (
    <Show when={documentStore.quickEditError}>
      {(error) => (
        <div class="docws-foot" classList={{ 'is-full-width': store.documentFullWidth }}>
          <div class="docws-sync-warning" role="alert">
            <details>
              <summary>Editing a local copy. Restore the original to sync.</summary>
              {error()}
            </details>
            <button
              type="button"
              class="docws-btn docws-btn-sm"
              disabled={retrying()}
              onClick={() => {
                setRetrying(true);
                void retryQuickEditSync().finally(() => setRetrying(false));
              }}
            >
              Retry sync
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}
