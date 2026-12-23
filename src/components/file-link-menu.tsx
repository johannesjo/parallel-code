import { DocumentIcon } from './icons';
import { IPC } from '../../electron/ipc/channels';
import { isImagePath } from '../../electron/shared/image-file';
import { editAsDocument } from '../documents/store';

import { isEditableDocumentPath } from '../lib/document-path';
import { fileLinkKind } from '../lib/file-kind';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { isMac } from '../lib/platform';
import { openFileInEditor, openInEditor, revealItemInDir } from '../lib/shell';
import { viewHtmlPage } from '../store/html-page';
import { showNotification, store } from '../store/store';
import {
  CopyIcon,
  DiffIcon,
  ExternalLinkIcon,
  EyeIcon,
  FolderIcon,
  LayersIcon,
  PencilIcon,
} from './icons';
import type { TerminalLinkAction } from './TerminalSelectionMenu';

/** What a clicked terminal link offers: menu entries, and what Cmd/Ctrl+click does. */
export interface FileLinkMenu {
  actions: TerminalLinkAction[];
  /** Absent when the file has nowhere to open without asking, such as a script with no editor. */
  open?: () => void;
}

/** The task's changed files; worktree-relative paths, as the changes list shows them. */
export interface ChangesLink {
  has: (relativePath: string) => boolean;
  /** Opens the file's diff, scrolled to `line` when given. */
  open: (relativePath: string, line?: number) => void;
}

export interface FileLinkContext {
  worktreePath: string;
  /** The task the link was clicked in; a document opened from it uses that task's terminal. */
  taskId?: string;
  openDialog: (filePath: string) => void;
  /** Where Cmd/Ctrl+click sends Markdown when that isn't always the dialog. */
  openMarkdown?: (filePath: string) => void;
  /** Present where the task shows a side panel; takes a worktree-relative path. */
  openInSidePanel?: (relativePath: string) => void;
  /** Present where the task has a changes dialog; a listed file opens there by default. */
  changes?: ChangesLink;
  /** Present where the task has the in-app image viewer; images open there by default. */
  openImage?: (filePath: string) => void;
}

/** The worktree-relative path the side panel and line jumps need, or undefined outside it. */
export function worktreeRelativePath(worktreePath: string, filePath: string): string | undefined {
  if (!filePath.startsWith(`${worktreePath}/`)) return undefined;
  const relative = filePath.slice(worktreePath.length + 1).replace(/^(\.\/)+/, '');
  return relative && !relative.split('/').includes('..') ? relative : undefined;
}

export function notifyOnFailure(filePath: string, opening: Promise<unknown>): void {
  opening.catch((err: unknown) =>
    showNotification(`Could not open ${filePath}: ${errMessage(err)}`, { tone: 'error' }),
  );
}

export function openWithDefaultApp(filePath: string): void {
  // shell.openPath reports failure as a returned message, not a rejection.
  const opening = invoke<string>(IPC.OpenPath, { filePath }).then((message) => {
    if (message) throw new Error(message);
  });
  notifyOnFailure(filePath, opening);
}

/**
 * Main expands ~/ for every channel; the renderer can't resolve other relative
 * paths. Windows terminals resolve links to drive paths, which main takes as they are.
 */
const isOpenablePath = (filePath: string) => /^(~?\/|[a-z]:[\\/])/i.test(filePath);

/** Only the line-jump channel knows the editor's line syntax, and it takes worktree files. */
function openWithEditor(
  filePath: string,
  line: number | undefined,
  { editorCommand, worktreePath }: { editorCommand: string; worktreePath: string },
): void {
  const relative = worktreeRelativePath(worktreePath, filePath);
  if (line && relative)
    notifyOnFailure(filePath, openFileInEditor(worktreePath, relative, { line, editorCommand }));
  else notifyOnFailure(filePath, openInEditor(editorCommand, filePath));
}

export function copyPath(filePath: string): void {
  navigator.clipboard
    .writeText(filePath)
    .then(() => showNotification('Path copied to clipboard'))
    .catch((err: unknown) =>
      showNotification(`Could not copy the path: ${errMessage(err)}`, { tone: 'error' }),
    );
}

function copyMarkdown(filePath: string): void {
  invoke<string>(IPC.ReadFileText, { filePath })
    .then((text) => navigator.clipboard.writeText(text))
    .then(() => showNotification('Markdown copied to clipboard'))
    .catch((err: unknown) =>
      showNotification(`Could not copy the Markdown: ${errMessage(err)}`, { tone: 'error' }),
    );
}

const shortcut = `${isMac ? 'Cmd' : 'Ctrl'}+click`;

/** Opens a file the task changed in the changes dialog, or undefined when it isn't listed. */
function changesOpener(filePath: string, ctx: FileLinkContext): (() => void) | undefined {
  const changes = ctx.changes;
  const relative = worktreeRelativePath(ctx.worktreePath, filePath);
  if (!changes || !relative || !changes.has(relative)) return undefined;
  return () => changes.open(relative);
}

/** `asDocument`: the document viewer replaces the dialog, which then never shows. */
function markdownActions(
  filePath: string,
  ctx: FileLinkContext,
  { isShortcut, asDocument }: { isShortcut: boolean; asDocument: boolean },
): TerminalLinkAction[] {
  const relative = worktreeRelativePath(ctx.worktreePath, filePath);
  const sidePanel = ctx.openInSidePanel;
  const openMarkdown = ctx.openMarkdown;
  // The lead entry is what Cmd/Ctrl+click does: the routed opener where there is one.
  return [
    ...(openMarkdown
      ? [
          {
            label: 'Open',
            title: isShortcut
              ? `What ${shortcut} does: the workspace for its files, else the ${asDocument ? 'document viewer' : 'dialog'}`
              : undefined,
            icon: () => <EyeIcon size={14} />,
            run: () => openMarkdown(filePath),
          },
        ]
      : []),
    ...(asDocument
      ? editAsDocumentActions(filePath, isShortcut && !openMarkdown, ctx.taskId)
      : [
          {
            label: 'Open in dialog',
            title:
              ctx.openMarkdown || !isShortcut ? undefined : `${shortcut} opens the dialog directly`,
            icon: () => <EyeIcon size={14} />,
            run: () => ctx.openDialog(filePath),
          },
        ]),
    ...(sidePanel && relative
      ? [
          {
            label: 'Open in side panel',
            icon: () => <LayersIcon size={14} />,
            run: () => sidePanel(relative),
          },
        ]
      : []),
  ];
}

function editAsDocumentActions(
  filePath: string,
  isShortcut: boolean,
  taskId?: string,
): TerminalLinkAction[] {
  return [
    {
      label: 'Edit as document',
      title: isShortcut
        ? `What ${shortcut} does: edit ${filePath} as a document (nothing is committed here)`
        : `Edit ${filePath} as a document (nothing is committed here)`,
      icon: () => <DocumentIcon size={14} />,
      run: () => editAsDocument(filePath, taskId),
    },
  ];
}

/** A worktree file's path as the changes list shows it; a folder's goes without its trailing "/". */
function copyRelativeItems(filePath: string, worktreePath: string): TerminalLinkAction[] {
  const relative = worktreeRelativePath(worktreePath, filePath)?.replace(/\/$/, '');
  return relative
    ? [
        {
          label: 'Copy relative path',
          icon: () => <CopyIcon size={14} />,
          run: () => copyPath(relative),
        },
      ]
    : [];
}

/**
 * For surfaces that open a file on a plain click (changes rows, chat links):
 * "What Cmd+click does: x" hints become plain "X", and other shortcut hints go.
 */
export function withoutClickHints(actions: TerminalLinkAction[]): TerminalLinkAction[] {
  return actions.map((action) => {
    const title = action.title?.replace(/^What \S+\+click does: (.)/, (_, first: string) =>
      first.toUpperCase(),
    );
    return { ...action, title: title?.includes('+click') ? undefined : title };
  });
}

/** Every place a file an agent printed can open, offered when its link is clicked. */
export function fileLinkMenu(
  filePath: string,
  line: number | undefined,
  ctx: FileLinkContext,
): FileLinkMenu {
  const kind = fileLinkKind(filePath);
  const openable = isOpenablePath(filePath);
  const editorCommand = store.editorCommand;
  const reveal = () => notifyOnFailure(filePath, revealItemInDir(filePath));
  const defaultApp = () => openWithDefaultApp(filePath);
  // Without an editor, "the editor" is the default app — which would run a script.
  const editor =
    editorCommand && openable
      ? () => openWithEditor(filePath, line, { editorCommand, worktreePath: ctx.worktreePath })
      : kind === 'executable'
        ? undefined
        : defaultApp;
  const openImage = ctx.openImage;
  const viewer =
    openImage && openable && isImagePath(filePath) ? () => openImage(filePath) : undefined;
  const pageViewer =
    openable && kind === 'html' ? () => viewHtmlPage(filePath, ctx.taskId) : undefined;
  const openChanges = kind === 'folder' ? undefined : changesOpener(filePath, ctx);
  // With document workspaces on, Markdown and HTML open in the document viewer (a page
  // built by a script in the page viewer instead), even when the task changed them;
  // "Open in changes" stays in the menu for the diff. Without them, HTML opens in the page viewer.
  // Tours are generated, so they keep the read-only dialog.
  const asDocument = store.documentWorkspacesEnabled && isEditableDocumentPath(filePath);
  // Images, videos and other binaries open in a viewer even when changed: a diff can't show them.
  const changesLeads = openChanges && kind !== 'binary' && !asDocument;
  const open =
    (changesLeads ? openChanges : undefined) ??
    {
      folder: defaultApp,
      markdown: () =>
        (
          ctx.openMarkdown ??
          (asDocument ? (path: string) => editAsDocument(path, ctx.taskId) : ctx.openDialog)
        )(filePath),
      html: asDocument ? () => editAsDocument(filePath, ctx.taskId) : (pageViewer ?? defaultApp),
      binary: viewer ?? defaultApp,
      executable: editor,
      text: editor,
    }[kind];
  const defaultAppItem = {
    label: kind === 'html' ? 'Open in browser' : 'Open with default app',
    icon: () => <ExternalLinkIcon size={14} />,
    run: defaultApp,
  };
  const editorItems = !editor
    ? []
    : editor === defaultApp
      ? [{ ...defaultAppItem, label: 'Open with default app' }]
      : [{ label: 'Open in editor', icon: () => <PencilIcon size={14} />, run: editor }];
  const primary = {
    folder: [{ label: 'Open folder', icon: () => <FolderIcon size={14} />, run: defaultApp }],
    markdown: [
      // A changed file's Cmd/Ctrl+click goes to the changes dialog instead, unless it opens as a document.
      ...markdownActions(filePath, ctx, { isShortcut: !changesLeads, asDocument }),
      ...editorItems,
    ],
    // Viewing comes before editing, though Cmd/Ctrl+click opens the document (its title says so).
    // Without an editor its entry would repeat "Open in browser".
    html: [
      ...(pageViewer
        ? [{ label: 'View page', icon: () => <EyeIcon size={14} />, run: pageViewer }]
        : []),
      ...(asDocument ? editAsDocumentActions(filePath, true, ctx.taskId) : []),
      defaultAppItem,
      ...(editor === defaultApp ? [] : editorItems),
    ],
    binary: [
      ...(viewer
        ? [{ label: 'Open in viewer', icon: () => <EyeIcon size={14} />, run: viewer }]
        : []),
      defaultAppItem,
    ],
    executable: editorItems,
    text: editorItems,
  }[kind];
  // A folder's "Open folder" already shows it; revealing it in its parent only confuses.
  const revealItems =
    openable && kind !== 'folder'
      ? [{ label: 'Show in folder', icon: () => <FolderIcon size={14} />, run: reveal }]
      : [];
  const changesItems = openChanges
    ? [
        {
          label: 'Open in changes',
          title: changesLeads
            ? `What ${shortcut} does: this file's diff in the changes dialog`
            : undefined,
          icon: () => <DiffIcon size={14} />,
          run: openChanges,
        },
      ]
    : [];
  return {
    actions: [
      ...(changesLeads ? changesItems : []),
      ...primary,
      ...(changesLeads ? [] : changesItems),
      ...revealItems,
      ...(kind === 'markdown'
        ? [
            {
              label: 'Copy Markdown',
              icon: () => <CopyIcon size={14} />,
              run: () => copyMarkdown(filePath),
            },
          ]
        : []),
      { label: 'Copy path', icon: () => <CopyIcon size={14} />, run: () => copyPath(filePath) },
      ...copyRelativeItems(filePath, ctx.worktreePath),
    ],
    open,
  };
}
