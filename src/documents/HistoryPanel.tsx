import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
} from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { formatRelativeAge } from '../lib/relativeAge';
import type { Project } from '../store/types';
import {
  activeDocumentPath,
  commitDocumentEdits,
  discardDocumentEdits,
  documentStore,
} from './store';
import {
  historyRefreshes,
  leaveVersion,
  selectedVersion,
  toggleVersion,
} from './history-selection';
import type { DocumentHistoryEntry } from './types';
import { RestoreVersionDialog } from './RestoreVersionDialog';
import { ToolbarPopover } from './ToolbarPopover';
import { WaitingRuns } from './WaitingRuns';
import { KebabIcon } from '../components/icons';

interface LoadedVersions {
  /** Which file and scope the entries belong to. */
  key: string;
  entries: DocumentHistoryEntry[];
}

function versionListKey(root: string, documentPath: string, whole: boolean): string {
  return JSON.stringify([root, documentPath, whole]);
}

function createVersionList(project: () => Project) {
  const [wholeProject, setWholeProject] = createSignal(false);
  const documentPath = () => activeDocumentPath() ?? project().documentPath ?? '';
  const [entries] = createResource(
    () => ({
      root: project().path,
      documentPath: documentPath(),
      whole: wholeProject(),
      head: documentStore.snapshot?.headSha,
      refreshes: historyRefreshes(),
    }),
    async ({ root, documentPath: docPath, whole }): Promise<LoadedVersions> => {
      const key = versionListKey(root, docPath, whole);
      if (!root || !docPath) return { key, entries: [] };
      const loaded = await invoke<DocumentHistoryEntry[]>(IPC.GetDocumentHistory, {
        projectRoot: root,
        documentPath: docPath,
        wholeProject: whole,
      });
      return { key, entries: loaded };
    },
  );
  // The last list read, so rows stay put while the same list refreshes or a refresh fails.
  const lastLoaded = createMemo<LoadedVersions | undefined>((prev) =>
    entries.state === 'ready' ? entries() : prev,
  );
  // Another file's or scope's entries never show while this one loads.
  const list = () => {
    const loaded = lastLoaded();
    const key = versionListKey(project().path, documentPath(), wholeProject());
    return loaded?.key === key ? loaded.entries : [];
  };
  createEffect(() => {
    const picked = selectedVersion();
    if (picked && entries.state === 'ready' && !list().some((entry) => entry.sha === picked.sha))
      leaveVersion();
  });
  return { entries, list, wholeProject, setWholeProject };
}

function HistoryMenu(props: {
  versions: ReturnType<typeof createVersionList>;
  busy: boolean;
  onSave: () => void;
  onRestore: () => void;
}) {
  const dirty = () => !!documentStore.snapshot?.dirty;
  return (
    <ToolbarPopover label="History options" icon={<KebabIcon size={16} />}>
      {(close) => (
        <>
          <label
            class="docws-toggle"
            title="Include versions that changed only other files of the project"
          >
            <input
              type="checkbox"
              checked={props.versions.wholeProject()}
              onChange={(e) => props.versions.setWholeProject(e.currentTarget.checked)}
            />
            All files
          </label>
          <button
            type="button"
            disabled={!dirty() || props.busy}
            title="Save all tracked file changes in this project as a version"
            onClick={() => {
              close();
              props.onSave();
            }}
          >
            Save version now
          </button>
          <button
            type="button"
            disabled={!dirty() || props.busy}
            onClick={() => {
              close();
              props.onRestore();
            }}
          >
            Restore last saved version…
          </button>
        </>
      )}
    </ToolbarPopover>
  );
}

/**
 * The History panel: what waits for a decision, then the document's saved
 * versions, newest first. Picking one shows its changes in the main area.
 */
export function HistoryPanel(props: { project: Project }) {
  const versions = createVersionList(() => props.project);
  const [action, setAction] = createSignal<'commit' | 'discard' | null>(null);
  const [confirmRestore, setConfirmRestore] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const clock = setInterval(() => setNowMs(Date.now()), 30_000);
  onCleanup(() => clearInterval(clock));

  function save() {
    setAction('commit');
    void commitDocumentEdits().finally(() => setAction(null));
  }
  function restore() {
    setAction('discard');
    void discardDocumentEdits()
      .then((restored) => {
        if (restored) setConfirmRestore(false);
      })
      .finally(() => setAction(null));
  }

  return (
    <div class="docws-history-panel">
      <div class="docws-rail-head">
        <span class="docws-rail-title">History</span>
        <HistoryMenu
          versions={versions}
          busy={!!action()}
          onSave={save}
          onRestore={() => setConfirmRestore(true)}
        />
      </div>
      <div class="docws-rail-list docws-history-list" aria-label="History">
        <WaitingRuns />
        <Show when={versions.entries.error}>
          <div class="docws-error">{errMessage(versions.entries.error)}</div>
        </Show>
        <Show when={versions.entries.loading && versions.list().length === 0}>
          <div class="docws-empty">Loading versions…</div>
        </Show>
        <Show when={versions.entries.state === 'ready' && versions.list().length === 0}>
          <div class="docws-empty">
            No versions yet. Every change you or an agent make is saved here.
          </div>
        </Show>
        <div role="listbox" aria-label="Versions">
          <For each={versions.list()}>
            {(entry) => (
              <button
                type="button"
                role="option"
                class="docws-history-entry"
                aria-selected={selectedVersion()?.sha === entry.sha}
                onClick={() => toggleVersion(entry)}
              >
                <span class="docws-history-subject">{entry.subject}</span>
                <span class="docws-history-meta">
                  <span>{formatRelativeAge(entry.timestamp * 1000, nowMs())}</span>
                  <span class="docws-badge">{entry.manual ? 'manual' : entry.trailers.Agent}</span>
                  <Show when={entry.trailers.Candidate}>
                    <span>candidate {entry.trailers.Candidate}</span>
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
      <RestoreVersionDialog
        open={confirmRestore()}
        busy={action() === 'discard'}
        quickEditSource={props.project.quickEditSource}
        onClose={() => setConfirmRestore(false)}
        onRestore={restore}
      />
    </div>
  );
}
