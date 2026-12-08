import { isExecutablePath } from '../../electron/shared/executable-path';
import { editAsDocument } from '../documents/store';
import { openFileInEditor, revealItemInDir } from '../lib/shell';
import { osPlatform } from '../lib/platform';
import { store } from '../store/store';
import type { MoreMenuItem } from './chat/MoreMenu';
import { fileLinkKind } from '../lib/file-kind';
import { copyPath, notifyOnFailure, openWithDefaultApp } from './file-link-menu';
import {
  CopyIcon,
  DiffIcon,
  DocumentIcon,
  ExternalLinkIcon,
  FolderIcon,
  PencilIcon,
} from './icons';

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
}

/** Right-click entries for a row of the changed-files list. */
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
  // A deleted file has nothing on disk to open or reveal.
  const gone = opts.status === 'D';
  const editorCommand = store.editorCommand;
  const openItems: MoreMenuItem[] = opts.isDir
    ? []
    : [
        // Main only launches the editor for a line jump; without one it uses the default app.
        ...(editorCommand
          ? [
              {
                label: 'Open in editor',
                icon: <PencilIcon size={14} />,
                disabled: gone,
                run: () =>
                  notifyOnFailure(
                    absolute,
                    openFileInEditor(opts.worktreePath, opts.path, { line: 1, editorCommand }),
                  ),
              },
            ]
          : []),
        // The default app would run a script, so those only open in the editor.
        ...(isExecutablePath(opts.path, osPlatform)
          ? []
          : [
              {
                label: 'Open with default app',
                icon: <ExternalLinkIcon size={14} />,
                disabled: gone,
                run: () => openWithDefaultApp(absolute),
              },
            ]),
      ];
  return [
    ...openItems,
    ...documentItems(opts, absolute, gone),
    {
      label: 'Show in folder',
      icon: <FolderIcon size={14} />,
      disabled: gone,
      run: () => notifyOnFailure(absolute, revealItemInDir(absolute)),
    },
    { label: 'Copy path', icon: <CopyIcon size={14} />, run: () => copyPath(absolute) },
  ];
}

function documentItems(opts: ChangedFileMenuOptions, absolute: string, gone: boolean) {
  const kind = fileLinkKind(opts.path);
  if (opts.isDir || !store.documentWorkspacesEnabled || (kind !== 'markdown' && kind !== 'html')) {
    return [];
  }
  const item: MoreMenuItem = {
    label: 'Edit as document',
    icon: <DocumentIcon size={14} />,
    disabled: gone,
    run: () => editAsDocument(absolute),
  };
  return [item];
}
