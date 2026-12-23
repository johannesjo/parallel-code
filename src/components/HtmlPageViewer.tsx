import { Show, createEffect, createSignal } from 'solid-js';
import { editAsDocument } from '../documents/store';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { isEditableDocumentPath } from '../lib/document-path';
import { store } from '../store/store';
import {
  closeHtmlPage,
  htmlPageHostTaskId,
  viewedHtmlPage,
  viewedHtmlPageTaskId,
} from '../store/html-page';
import { Dialog } from './Dialog';
import { openWithDefaultApp } from './file-link-menu';
import { IconButton } from './IconButton';
import { CloseIcon, DocumentIcon, ExternalLinkIcon, PencilIcon } from './icons';
import { SandboxedPage } from './SandboxedPage';
import './html-page-viewer.css';

/** The page viewer, over whatever view it was opened from; mounted once for the window. */
export function HtmlPageViewer() {
  const inBackground = () => {
    const host = htmlPageHostTaskId();
    return host !== undefined && host !== store.activeTaskId;
  };
  // Its task will not come back to show it.
  createEffect(() => {
    const host = htmlPageHostTaskId();
    if (host && !store.tasks[host]) closeHtmlPage();
  });
  return (
    <DialogsHiddenContext.Provider value={inBackground}>
      <Dialog
        open={viewedHtmlPage() !== null}
        onClose={closeHtmlPage}
        ariaLabel="Page viewer"
        // A lightbox over everything, like the image viewer: pages open from popovers and dialogs too.
        zIndex={3000}
        width="96vw"
        fullWindow
        panelStyle={{
          height: '92%',
          'max-height': '92%',
          'box-sizing': 'border-box',
          padding: '0',
          overflow: 'hidden',
        }}
      >
        <Show when={viewedHtmlPage()} keyed>
          {(filePath) => <HtmlPageBody filePath={filePath} onClose={closeHtmlPage} />}
        </Show>
      </Dialog>
    </DialogsHiddenContext.Provider>
  );
}

function HtmlPageBody(props: { filePath: string; onClose: () => void }) {
  const [blocked, setBlocked] = createSignal(false);
  const fileName = () => props.filePath.split(/[\\/]/).pop() ?? props.filePath;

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
            class="icon-btn html-page-edit"
            title="Edit the page as a document"
            onClick={() => {
              props.onClose();
              editAsDocument(props.filePath, viewedHtmlPageTaskId());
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
      <SandboxedPage
        filePath={props.filePath}
        onEscape={props.onClose}
        onBlocked={() => setBlocked(true)}
      />
    </div>
  );
}
