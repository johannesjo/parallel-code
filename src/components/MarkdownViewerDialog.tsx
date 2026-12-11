import { ExternalLinkIcon } from './icons';
import { Show, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';

import { editAsDocument } from '../documents/store';
import { isEditableDocumentPath } from '../lib/document-path';
import { sf } from '../lib/fontScale';
import { invoke } from '../lib/ipc';
import { windowChromeTopInset } from '../lib/platform';
import { errMessage, warn as logWarn } from '../lib/log';
import { createHighlightedMarkdown } from '../lib/marked-shiki';
import { theme } from '../lib/theme';
import { store } from '../store/store';
import { Dialog } from './Dialog';
import { CheckIcon, CloseIcon, CopyIcon } from './icons';

/** A Markdown file a terminal link pointed at, shown in a dialog over the task. */
export interface MarkdownViewer {
  show: (filePath: string) => void;
  view: () => JSX.Element;
}

/** Owns the dialog's state, so any terminal of the task can open a file in it. */
export function createMarkdownViewer(): MarkdownViewer {
  const [content, setContent] = createSignal('');
  const [filePath, setFilePath] = createSignal('');
  const [open, setOpen] = createSignal(false);

  function showContent(path: string, text: string) {
    setContent(text);
    setFilePath(path);
    setOpen(true);
  }

  function show(path: string) {
    // With document workspaces on, the document viewer is where these files open;
    // nothing is kept of it unless work is made there.
    if (store.documentWorkspacesEnabled && isEditableDocumentPath(path)) {
      editAsDocument(path);
      return;
    }
    invoke<string>(IPC.ReadFileText, { filePath: path })
      .then((text) => showContent(path, text))
      .catch((err) => showContent(path, `**Error loading file:** ${String(err)}`));
  }

  return {
    show,
    view: () => (
      <MarkdownViewerDialog
        open={open()}
        onClose={() => setOpen(false)}
        content={content()}
        fileName={filePath().split('/').pop() ?? filePath()}
        filePath={filePath()}
      />
    ),
  };
}

function MarkdownViewerDialog(props: {
  open: boolean;
  onClose: () => void;
  content: string;
  fileName: string;
  filePath: string;
}) {
  const html = createHighlightedMarkdown(() => props.content);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

  function copyMarkdown() {
    navigator.clipboard
      .writeText(props.content)
      .then(() => {
        setCopied(true);
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => setCopied(false), 1500);
      })
      .catch((err: unknown) => {
        logWarn('clipboard', 'Could not copy Markdown', { err: errMessage(err) });
      });
  }

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      width="100vw"
      panelStyle={{
        height: '100vh',
        'max-height': 'none',
        'max-width': 'none',
        'border-radius': '0',
        border: 'none',
        overflow: 'hidden',
        padding: '0',
        gap: '0',
      }}
    >
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          gap: '10px',
          // full screen reaches the window chrome; keep the header clear of it, as the diff viewer does
          padding: `${windowChromeTopInset + 12}px 20px 12px`,
          'border-bottom': `1px solid ${theme.border}`,
          'flex-shrink': '0',
        }}
      >
        <span
          style={{
            'font-size': sf(14),
            color: theme.fg,
            'font-weight': '600',
            'font-family': "'JetBrains Mono', monospace",
          }}
        >
          {props.fileName}
        </span>
        <span style={{ flex: '1' }} />
        <button
          onClick={copyMarkdown}
          style={{
            background: 'transparent',
            border: 'none',
            color: copied() ? theme.success : theme.fgMuted,
            cursor: 'pointer',
            padding: '4px',
            display: 'flex',
            'align-items': 'center',
            'border-radius': 'var(--radius-xs)',
          }}
          title={copied() ? 'Copied' : 'Copy Markdown'}
        >
          {copied() ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
        </button>
        <Show when={props.filePath}>
          <button
            onClick={() => {
              invoke(IPC.OpenPath, { filePath: props.filePath }).catch(console.error);
            }}
            style={{
              background: 'transparent',
              border: 'none',
              color: theme.fgMuted,
              cursor: 'pointer',
              padding: '4px',
              display: 'flex',
              'align-items': 'center',
              'border-radius': 'var(--radius-xs)',
            }}
            title="Open in editor"
          >
            <ExternalLinkIcon />
          </button>
        </Show>
        <button
          onClick={() => props.onClose()}
          style={{
            background: 'transparent',
            border: 'none',
            color: theme.fgMuted,
            cursor: 'pointer',
            padding: '4px',
            display: 'flex',
            'align-items': 'center',
            'border-radius': 'var(--radius-xs)',
          }}
          title="Close"
        >
          <CloseIcon />
        </button>
      </div>
      <div
        style={{
          flex: '1',
          'overflow-y': 'auto',
          padding: '28px 40px',
        }}
      >
        <div
          class="plan-markdown plan-markdown-dialog"
          // keep the line length the old 1200px dialog had; full-width lines are hard to read
          style={{ color: theme.fg, 'max-width': '1120px', margin: '0 auto' }}
          // eslint-disable-next-line solid/no-innerhtml -- local markdown files from worktree
          innerHTML={html()}
        />
      </div>
    </Dialog>
  );
}
