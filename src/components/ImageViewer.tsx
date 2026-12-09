import { Match, Switch, createSignal } from 'solid-js';
import type { JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { Dialog } from './Dialog';
import { openWithDefaultApp } from './file-link-menu';
import { IconButton } from './IconButton';
import { ExternalLinkIcon } from './icons';
import {
  ZoomControls,
  ZoomStage,
  createViewerKeys,
  createZoomPan,
  zoomKeys,
  type ZoomPan,
} from './zoom-stage';

/** An image file a link pointed at, shown full-window over the task. */
export interface ImageViewer {
  show: (filePath: string) => void;
  view: () => JSX.Element;
}

/** Electron wraps every IPC rejection in this; the reason after it is what users need. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

type Shown =
  | { status: 'loading'; filePath: string }
  | { status: 'ready'; filePath: string; dataUrl: string }
  | { status: 'error'; filePath: string; message: string };

/** Owns the viewer's state, so any link in the task can open an image in it. */
export function createImageViewer(): ImageViewer {
  const [shown, setShown] = createSignal<Shown>();
  const zoom = createZoomPan();
  let request = 0;

  function show(filePath: string) {
    const current = ++request;
    zoom.reset();
    // Open at once; a large image would otherwise make the click feel ignored.
    setShown({ status: 'loading', filePath });
    invoke<string>(IPC.ReadImageFile, { filePath })
      .then((dataUrl) => {
        if (current !== request) return;
        // Zooming while it loaded had no image to clamp against.
        zoom.reset();
        setShown({ status: 'ready', filePath, dataUrl });
      })
      .catch((err: unknown) => {
        if (current !== request) return;
        const message = errMessage(err).replace(REMOTE_ERROR_PREFIX, '');
        setShown({ status: 'error', filePath, message });
      });
  }

  const close = () => {
    request++;
    setShown(undefined);
  };
  createViewerKeys(() => shown()?.status === 'ready', zoomKeys(zoom), zoom.element);

  return {
    show,
    view: () => (
      <Dialog
        open={shown() !== undefined}
        onClose={close}
        ariaLabel="Image viewer"
        // A lightbox over everything (--z-top), popovers and dialogs it opened from included.
        zIndex={3000}
        width="96vw"
        panelStyle={{ height: '92vh', 'max-height': '92vh', padding: '12px', gap: '8px' }}
      >
        <ImageViewerBody shown={shown()} zoom={zoom} />
      </Dialog>
    ),
  };
}

function ImageViewerBody(props: { shown: Shown | undefined; zoom: ZoomPan }) {
  const filePath = () => props.shown?.filePath ?? '';
  const fileName = () => filePath().split(/[\\/]/).pop() ?? filePath();
  return (
    <>
      <div class="screen-viewer-bar">
        <span class="screen-viewer-title" title={filePath()}>
          {fileName()}
        </span>
        <span class="screen-viewer-spacer" />
        <ZoomControls zoom={props.zoom} />
        <IconButton
          icon={<ExternalLinkIcon />}
          title="Open in the system viewer"
          onClick={() => openWithDefaultApp(filePath())}
        />
      </div>
      <Switch>
        <Match when={props.shown?.status === 'ready' && props.shown}>
          {(ready) => <ZoomStage zoom={props.zoom} src={ready().dataUrl} alt={fileName()} />}
        </Match>
        <Match when={props.shown?.status === 'error' && props.shown}>
          {(failed) => (
            <p class="screen-viewer-stage image-viewer-message" role="alert">
              Could not show {fileName()}: {failed().message}
            </p>
          )}
        </Match>
        <Match when={props.shown?.status === 'loading'}>
          <p class="screen-viewer-stage image-viewer-message">Loading…</p>
        </Match>
      </Switch>
      <p class="screen-viewer-hint">
        scroll or + − to zoom · drag to pan · double-click or 0 to fit
      </p>
    </>
  );
}
