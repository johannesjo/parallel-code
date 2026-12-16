import { createSignal, For } from 'solid-js';
import { openDialog } from '../lib/dialog';
import { extraFolderName, isSameOrInsideFolder, sanitizeExtraFolders } from '../lib/extra-folders';
import { theme } from '../lib/theme';
import { CloseIcon, FolderIcon } from './icons';
import { projectButtonStyle, projectHintStyle } from './ProjectDialogParts';

interface ProjectExtraFoldersFieldProps {
  folders: string[];
  /** The project's own folder; tasks already get their own copy of it. */
  projectRoot: string;
  onChange: (folders: string[]) => void;
}

const rowStyle = {
  display: 'flex',
  'align-items': 'center',
  gap: '8px',
  padding: '4px 4px 4px 12px',
  background: theme.bgInput,
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-sm)',
};

const pathStyle = {
  flex: '1',
  'min-width': '0',
  overflow: 'hidden',
  'text-overflow': 'ellipsis',
  'white-space': 'nowrap',
  'font-size': '12px',
  'font-family': "'JetBrains Mono', monospace",
  color: theme.fgSubtle,
};

/** Folders outside the project that new tasks' agents may also edit. */
export function ProjectExtraFoldersField(props: ProjectExtraFoldersFieldProps) {
  const [error, setError] = createSignal('');

  async function add() {
    setError('');
    const picked = await openDialog({ directory: true, multiple: false });
    if (typeof picked !== 'string') return;
    // An agent given its own project folder, or a parent of it, would edit the
    // main checkout and other tasks' worktrees, not just its task's copy.
    if (isSameOrInsideFolder(picked, props.projectRoot)) {
      setError('That folder is part of this project');
      return;
    }
    if (isSameOrInsideFolder(props.projectRoot, picked)) {
      setError('That folder contains this project');
      return;
    }
    // The main process refuses such paths outright, so the list would drop it.
    if (picked.includes('..')) {
      setError('Folder paths containing ".." are not supported');
      return;
    }
    props.onChange(sanitizeExtraFolders([...props.folders, picked]) ?? []);
  }

  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
      <For each={props.folders}>
        {(folder) => (
          <div style={rowStyle}>
            <span style={{ 'font-size': '13px', color: theme.fg }}>{extraFolderName(folder)}</span>
            <span title={folder} style={pathStyle}>
              {folder}
            </span>
            <button
              type="button"
              class="icon-btn"
              aria-label={`Remove folder ${folder}`}
              title="Remove folder"
              onClick={() => props.onChange(props.folders.filter((f) => f !== folder))}
              style={{
                display: 'inline-flex',
                background: 'transparent',
                border: 'none',
                color: theme.fgSubtle,
                cursor: 'pointer',
                padding: '4px',
              }}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        )}
      </For>
      <div style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}>
        <button
          class="btn-with-icon btn-secondary"
          type="button"
          onClick={() =>
            add().catch((err: unknown) =>
              setError(`Could not open the folder picker: ${String(err)}`),
            )
          }
          style={projectButtonStyle}
        >
          <FolderIcon size={12} />
          Add folder…
        </button>
        {/* Always rendered so a message appearing doesn't move the hint below. */}
        <span role="status" style={{ 'font-size': '12px', color: theme.warning }}>
          {error()}
        </span>
      </div>
      <div style={projectHintStyle}>
        Agents in new tasks can also read and edit these folders. They are edited in place, not
        copied, so tasks running at the same time share them. A task keeps the list it started with.
        Works with Claude Code, Codex and Copilot, outside Docker; Codex in chat view does not get
        them yet.
      </div>
    </div>
  );
}
