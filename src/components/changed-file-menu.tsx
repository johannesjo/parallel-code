import type { MoreMenuItem } from './chat/MoreMenu';
import { copyPath, fileLinkMenu } from './file-link-menu';
import { CopyIcon, DiffIcon } from './icons';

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
}

/**
 * Right-click entries for a row of the changed-files list: the diff, then the
 * same entries a terminal or chat link to the file offers, then its relative path.
 */
export function changedFileMenuItems(opts: ChangedFileMenuOptions): MoreMenuItem[] {
  const openDiff = opts.openDiff;
  const diffItems: MoreMenuItem[] =
    openDiff && !opts.isDir
      ? [{ label: 'Open diff', icon: <DiffIcon size={14} />, run: openDiff }]
      : [];
  const copyRelative: MoreMenuItem = {
    label: 'Copy relative path',
    icon: <CopyIcon size={14} />,
    run: () => copyPath(opts.path),
  };
  if (!opts.onDisk) return [...diffItems, copyRelative];
  return [...diffItems, ...diskItems(opts), copyRelative];
}

function diskItems(opts: ChangedFileMenuOptions): MoreMenuItem[] {
  // Git reports paths with "/"; on a Windows worktree, copied paths use its backslashes.
  const sep = opts.worktreePath.includes('\\') ? '\\' : '/';
  const absolute = `${opts.worktreePath}${sep}${opts.path.replaceAll('/', sep)}`;
  // A trailing separator is what marks a folder for the shared menu.
  const target = opts.isDir ? `${absolute}${sep}` : absolute;
  // A deleted file has nothing on disk to open or reveal; its path can still be copied.
  const gone = opts.status === 'D';
  const { actions } = fileLinkMenu(target, undefined, {
    worktreePath: opts.worktreePath,
    openDialog: opts.openDialog,
  });
  return actions.map((action) => ({
    label: action.label,
    title: action.title,
    icon: action.icon?.(),
    disabled: action.disabled || (gone && action.label !== 'Copy path'),
    // The folder marker is for the shared menu; the copied path goes without it.
    run: action.label === 'Copy path' ? () => copyPath(absolute) : action.run,
  }));
}
