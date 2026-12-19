import type { MoreMenuItem } from './chat/MoreMenu';
import { copyPath, fileLinkMenu, withoutClickHints, type FileLinkContext } from './file-link-menu';
import { CopyIcon, DiffIcon } from './icons';
import type { TerminalLinkAction } from './TerminalSelectionMenu';

export interface ChangedFileMenuOptions {
  worktreePath: string;
  /** Worktree-relative path of the row; a folder for directory rows. */
  path: string;
  isDir: boolean;
  /** Git status letter of a file row; 'D' means it no longer exists on disk. */
  status?: string;
  /** False when the listed files aren't in a worktree on disk, such as a tour's snapshot. */
  onDisk: boolean;
  /** Absent where the list has no diff to open. */
  openDiff?: () => void;
  /** Shows a Markdown file in the reading dialog, as a terminal link's menu does. */
  openDialog: (filePath: string) => void;
  /** Present where the task has a side panel; shows the row's Markdown file there. */
  openInSidePanel?: () => void;
  /** Present where the list has the in-app image viewer. */
  openImage?: (filePath: string) => void;
  /** The task the list belongs to; a file opened as a document uses its terminal. */
  taskId?: string;
}

const OPEN_DIFF = 'Open in changes';
const COPY_PATH = 'Copy path';
const COPY_RELATIVE = 'Copy relative path';
// A deleted file has nothing on disk to open or reveal; its diff and paths still work.
const WORKS_WHEN_GONE = new Set([OPEN_DIFF, COPY_PATH, COPY_RELATIVE]);

/**
 * Right-click entries for a row of the changed-files list: the same entries a
 * terminal, chat or card link to the file offers, its diff included.
 */
export function changedFileMenuItems(opts: ChangedFileMenuOptions): MoreMenuItem[] {
  const openDiff = opts.openDiff;
  const diffItem: MoreMenuItem | undefined =
    openDiff && !opts.isDir
      ? { label: OPEN_DIFF, icon: <DiffIcon size={14} />, run: openDiff }
      : undefined;
  const copyRelative: MoreMenuItem = {
    label: COPY_RELATIVE,
    icon: <CopyIcon size={14} />,
    run: () => copyPath(opts.path),
  };
  if (!opts.onDisk) return [...(diffItem ? [diffItem] : []), copyRelative];
  const items = diskItems(opts);
  const has = (label: string) => items.some((item) => item.label === label);
  // The shared menu reads only "/" paths: a Windows worktree gets the row's own entries.
  return [
    ...(diffItem && !has(OPEN_DIFF) ? [diffItem] : []),
    ...items,
    ...(has(COPY_RELATIVE) ? [] : [copyRelative]),
  ];
}

function diskItems(opts: ChangedFileMenuOptions): MoreMenuItem[] {
  // Git reports paths with "/"; on a Windows worktree, copied paths use its backslashes.
  const sep = opts.worktreePath.includes('\\') ? '\\' : '/';
  const absolute = `${opts.worktreePath}${sep}${opts.path.replaceAll('/', sep)}`;
  // A trailing separator is what marks a folder for the shared menu.
  const target = opts.isDir ? `${absolute}${sep}` : absolute;
  const gone = opts.status === 'D';
  const { actions } = fileLinkMenu(target, undefined, linkContext(opts));
  // A row opens on a plain click, so the shared menu's Cmd/Ctrl+click hints don't apply.
  return withoutClickHints(actions).map((action) => ({
    label: action.label,
    title: action.title,
    icon: action.icon?.(),
    disabled: action.disabled || (gone && !WORKS_WHEN_GONE.has(action.label)),
    run: copiedPathRun(action, absolute),
  }));
}

function linkContext(opts: ChangedFileMenuOptions): FileLinkContext {
  const { openDiff, openInSidePanel } = opts;
  return {
    worktreePath: opts.worktreePath,
    taskId: opts.taskId,
    openDialog: opts.openDialog,
    openImage: opts.openImage,
    openInSidePanel: openInSidePanel ? () => openInSidePanel() : undefined,
    changes: openDiff ? { has: (path) => path === opts.path, open: () => openDiff() } : undefined,
  };
}

/** The folder marker is for the shared menu; the copied path goes without it. */
function copiedPathRun(action: TerminalLinkAction, absolute: string): () => void {
  return action.label === COPY_PATH ? () => copyPath(absolute) : action.run;
}
