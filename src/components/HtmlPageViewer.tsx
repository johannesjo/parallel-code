import { Match, Show, Switch, createSignal, onCleanup, onMount } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { editPageAsDocument } from '../documents/store';
import { isEditableDocumentPath } from '../lib/document-path';
import { store } from '../store/store';
import { closeHtmlPage, viewedHtmlPage } from '../store/html-page';
import { createRateLimit } from '../viz/action-gate';
import { Dialog } from './Dialog';
import { openWithDefaultApp } from './file-link-menu';
import { IconButton } from './IconButton';
import { CloseIcon, DocumentIcon, ExternalLinkIcon, PencilIcon } from './icons';
import './html-page-viewer.css';

/** Electron wraps every IPC rejection in this; the reason after it is what users need. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

/**
 * Far above what the page's bridge sends (one message per Escape), and far
 * below what stalls the app if a hostile page floods it.
 */
const MESSAGES_PER_SECOND = 50;

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string };

/** The page viewer, over whatever view it was opened from; mounted once for the window. */
export function HtmlPageViewer() {
  return (
    <Dialog
      open={viewedHtmlPage() !== null}
      onClose={closeHtmlPage}
      ariaLabel="Page viewer"
      // A lightbox over everything, like the image viewer: pages open from popovers and dialogs too.
      zIndex={3000}
      width="96vw"
      panelStyle={{
        height: '92dvh',
        'max-height': '92dvh',
        'box-sizing': 'border-box',
        padding: '0',
        overflow: 'hidden',
      }}
    >
      <Show when={viewedHtmlPage()} keyed>
        {(filePath) => <HtmlPageBody filePath={filePath} onClose={closeHtmlPage} />}
      </Show>
    </Dialog>
  );
}

function HtmlPageBody(props: { filePath: string; onClose: () => void }) {
  const [loaded, setLoaded] = createSignal<Loaded>({ status: 'loading' });
  const [blocked, setBlocked] = createSignal(false);
  const fileName = () => props.filePath.split(/[\\/]/).pop() ?? props.filePath;
  const url = () => {
    const state = loaded();
    return state.status === 'ready' ? state.url : undefined;
  };
  const failure = () => {
    const state = loaded();
    return state.status === 'error' ? state.message : undefined;
  };
  let frame: HTMLIFrameElement | undefined;

  onMount(() => {
    let current = true;
    onCleanup(() => (current = false));
    invoke<string>(IPC.OpenHtmlPage, { filePath: props.filePath }).then(
      (pageUrl) => current && setLoaded({ status: 'ready', url: pageUrl }),
      (err: unknown) => {
        if (!current) return;
        setLoaded({ status: 'error', message: errMessage(err).replace(REMOTE_ERROR_PREFIX, '') });
      },
    );
    const withinBudget = createRateLimit(MESSAGES_PER_SECOND, 1000);
    const onMessage = (event: MessageEvent) => {
      // Only the page's own frame is heard, and only the two things its bridge says.
      if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
      // A flood is dropped, not obeyed; Escape works again once it stops.
      if (!withinBudget()) return;
      const said: unknown = (event.data as { pcPage?: unknown } | null)?.pcPage;
      if (said === 'close') props.onClose();
      else if (said === 'blocked') setBlocked(true);
    };
    window.addEventListener('message', onMessage);
    onCleanup(() => window.removeEventListener('message', onMessage));
  });

  return (
    <div class="html-page">
      <header class="html-page-header">
        <DocumentIcon size={18} />
        <h2 class="html-page-title" title={props.filePath}>
          {fileName()}
        </h2>
        {/* Space kept while hidden, so the header never shifts when a page reports in. */}
        <p class="html-page-note" style={{ visibility: blocked() ? 'visible' : 'hidden' }}>
          Internet content is blocked here, so parts may be missing.
        </p>
        <Show when={store.documentWorkspacesEnabled && isEditableDocumentPath(props.filePath)}>
          <button
            type="button"
            class="btn-secondary btn-with-icon"
            title="Edit the page's text as a document (its scripts don't run there)"
            onClick={() => {
              props.onClose();
              editPageAsDocument(props.filePath);
            }}
          >
            <PencilIcon size={14} />
            Edit
          </button>
        </Show>
        <IconButton
          icon={<ExternalLinkIcon />}
          title="Open in browser"
          onClick={() => openWithDefaultApp(props.filePath)}
        />
        <IconButton icon={<CloseIcon />} title="Close page viewer" onClick={props.onClose} />
      </header>
      <Switch>
        <Match when={failure()}>
          {(message) => (
            <p class="html-page-error" role="alert">
              Could not show {fileName()}: {message()}
            </p>
          )}
        </Match>
        <Match when={url()}>
          {(src) => (
            <iframe
              ref={frame}
              class="html-page-frame"
              title={fileName()}
              src={src()}
              // No popups, downloads or top navigation. Same-origin keeps storage
              // and data files working: the origin is the page's own folder, never the app's.
              sandbox="allow-scripts allow-same-origin allow-forms"
            />
          )}
        </Match>
      </Switch>
    </div>
  );
}
