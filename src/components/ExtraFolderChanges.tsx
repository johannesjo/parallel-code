import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, ExtraFolderChanges as FolderChanges } from '../ipc/types';
import { extraFolderName } from '../lib/extra-folders';
import { sf } from '../lib/fontScale';
import { invoke } from '../lib/ipc';
import { getStatusColor } from '../lib/status-colors';
import { theme } from '../lib/theme';
import { isWindowVisible } from '../lib/windowVisibility';

/** The task's own file list polls git at the same pace. */
const POLL_MS = 5000;

const SHARED_HINT =
  "Extra folders are edited in place and shared by every task in this project, so this lists all of their uncommitted changes, not only this task's. Merging the task leaves them as they are.";

type FolderState = FolderChanges | { kind: 'error' };
type FolderEntry = readonly [folder: string, state: FolderState];

interface ExtraFolderChangesProps {
  folders: readonly string[];
  /** Polls only while the task is active, like the task's own file list. */
  isActive: boolean;
}

async function loadFolder(folder: string): Promise<FolderEntry> {
  try {
    return [folder, await invoke<FolderChanges>(IPC.GetExtraFolderChanges, { folder })];
  } catch (err) {
    console.warn(`Failed to read changes in extra folder ${folder}:`, err);
    return [folder, { kind: 'error' }];
  }
}

function folderNote(state: FolderState | undefined): string {
  if (!state) return '';
  if (state.kind === 'missing') return 'Folder not found';
  if (state.kind === 'not-git') return 'Not a git repository';
  if (state.kind === 'error') return "Changes couldn't be read";
  const count = state.files.length;
  if (count === 0) return 'No uncommitted changes';
  return `${count} file${count === 1 ? '' : 's'}`;
}

/**
 * Read-only list of the uncommitted changes in a task's extra folders. They
 * are not part of the task's branch, so nothing here commits or merges them.
 */
export function ExtraFolderChanges(props: ExtraFolderChangesProps) {
  // Unchanged polls keep the rendered rows instead of rebuilding them.
  const [entries, setEntries] = createSignal<readonly FolderEntry[]>([], {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const stateOf = (folder: string) => entries().find(([f]) => f === folder)?.[1];

  createEffect(() => {
    const folders = [...props.folders];
    let cancelled = false;
    let inFlight = false;
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      const loaded = await Promise.all(folders.map(loadFolder));
      inFlight = false;
      if (!cancelled) setEntries(loaded);
    }
    void refresh();
    const timer = props.isActive
      ? setInterval(() => {
          if (isWindowVisible()) void refresh();
        }, POLL_MS)
      : undefined;
    onCleanup(() => {
      cancelled = true;
      if (timer !== undefined) clearInterval(timer);
    });
  });

  return (
    <section
      aria-label="Extra folder changes"
      style={{
        'flex-shrink': '0',
        // The task's own changes keep most of the pane.
        'max-height': '40%',
        overflow: 'auto',
        'border-top': `1px solid ${theme.border}`,
      }}
    >
      <div class="task-pane-heading" style={{ 'font-size': sf(11) }} title={SHARED_HINT}>
        <span style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
          Extra folders · uncommitted, shared by all tasks
        </span>
      </div>
      <div
        class="extra-folder-changes-list"
        style={{
          padding: '4px 0',
          'font-family': "'JetBrains Mono', monospace",
          'font-size': sf(12),
        }}
      >
        <For each={props.folders}>
          {(folder) => <FolderChangesBlock folder={folder} state={stateOf(folder)} />}
        </For>
      </div>
    </section>
  );
}

function FolderChangesBlock(props: { folder: string; state: FolderState | undefined }) {
  const files = () => (props.state?.kind === 'changes' ? props.state.files : []);
  return (
    <div data-extra-folder={props.folder}>
      <div
        title={props.folder}
        style={{ display: 'flex', gap: '6px', padding: '2px 8px', 'white-space': 'nowrap' }}
      >
        <span style={{ color: theme.fg, overflow: 'hidden', 'text-overflow': 'ellipsis' }}>
          {extraFolderName(props.folder)}
        </span>
        <span
          style={{ color: theme.fgMuted, overflow: 'hidden', 'text-overflow': 'ellipsis' }}
          title={
            props.state?.kind === 'not-git'
              ? 'Changes are listed only for a folder that is the root of a git repository.'
              : undefined
          }
        >
          {folderNote(props.state)}
        </span>
      </div>
      <Show when={files().length > 0}>
        <ul style={{ 'list-style': 'none', margin: '0', padding: '0' }}>
          <For each={files()}>{(file) => <ExtraFolderFileRow file={file} />}</For>
        </ul>
      </Show>
    </div>
  );
}

function ExtraFolderFileRow(props: { file: ChangedFile }) {
  return (
    <li
      style={{
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        padding: '2px 8px 2px 16px',
        'white-space': 'nowrap',
      }}
    >
      <span
        style={{
          color: getStatusColor(props.file.status),
          'font-weight': '600',
          width: '12px',
          'text-align': 'center',
          'flex-shrink': '0',
        }}
      >
        {props.file.status}
      </span>
      <span
        title={props.file.path}
        style={{ flex: '1', overflow: 'hidden', 'text-overflow': 'ellipsis', color: theme.fg }}
      >
        {props.file.path}
      </span>
      <Show when={props.file.lines_added > 0 || props.file.lines_removed > 0}>
        <span style={{ color: theme.success, 'flex-shrink': '0' }}>+{props.file.lines_added}</span>
        <span style={{ color: theme.error, 'flex-shrink': '0' }}>-{props.file.lines_removed}</span>
      </Show>
    </li>
  );
}
