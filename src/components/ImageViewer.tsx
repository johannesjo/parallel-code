import { Match, Show, Switch, batch, createEffect, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import type { MarkupShape } from '../lib/image-markup';
import { errMessage } from '../lib/log';
import { sourceFromDataUrl } from '../lib/marked-image';
import { mod } from '../lib/platform';
import { Dialog } from './Dialog';
import { openWithDefaultApp } from './file-link-menu';
import { IconButton } from './IconButton';
import { ImageMarkup } from './ImageMarkup';
import { MarkedImageActions, type SendImage } from './MarkedImageActions';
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
  /** `send` delivers the marked-up image to the agent the link came from, where there is one. */
  show: (filePath: string, send?: SendImage) => void;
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
  const [marking, setMarking] = createSignal(false);
  // The drawing belongs to the image shown: another image or closing drops it.
  const [shapes, setShapes] = createSignal<MarkupShape[]>([]);
  const [send, setSend] = createSignal<SendImage>();
  const zoom = createZoomPan();
  let request = 0;
  const clearMarkup = () =>
    batch(() => {
      setMarking(false);
      setShapes([]);
    });

  function show(filePath: string, sendTo?: SendImage) {
    const current = ++request;
    zoom.reset();
    clearMarkup();
    // A function in a signal would be called as an updater; wrap it.
    setSend(() => sendTo);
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
    clearMarkup();
    setShown(undefined);
  };
  // Markup takes the keys itself; + − 0 would zoom a view it hides.
  createViewerKeys(() => shown()?.status === 'ready' && !marking(), zoomKeys(zoom), zoom.element);
  // A held Escape leaves markup on its first press; its repeats must not then close the drawing away.
  createEffect(() => {
    if (!shapes().length) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.repeat) event.preventDefault();
    };
    document.addEventListener('keydown', handler, true);
    onCleanup(() => document.removeEventListener('keydown', handler, true));
  });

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
        // A stroke that slips onto the backdrop must not throw the drawing away.
        closeOnBackdrop={shapes().length === 0}
        panelStyle={{ height: '92vh', 'max-height': '92vh', padding: '12px', gap: '8px' }}
      >
        <ImageViewerBody
          shown={shown()}
          zoom={zoom}
          markup={{
            marking: marking(),
            shapes: shapes(),
            send: send(),
            setMarking,
            setShapes,
            onSent: close,
          }}
        />
      </Dialog>
    ),
  };
}

interface MarkupState {
  marking: boolean;
  shapes: MarkupShape[];
  setMarking: (marking: boolean) => void;
  setShapes: (shapes: MarkupShape[]) => void;
  send: SendImage | undefined;
  /** A sent image is done with; the viewer closes. */
  onSent: () => void;
}

function ImageViewerBody(props: { shown: Shown | undefined; zoom: ZoomPan; markup: MarkupState }) {
  const ready = () => (props.shown?.status === 'ready' ? props.shown : undefined);
  const filePath = () => props.shown?.filePath ?? '';
  const fileName = () => filePath().split(/[\\/]/).pop() ?? filePath();
  // Markup puts its tools in this bar rather than in a row of their own above the image.
  const [toolbarSlot, setToolbarSlot] = createSignal<HTMLElement>();
  const [error, setError] = createSignal('');
  let markUpButton: HTMLButtonElement | undefined;
  return (
    <>
      <div class="screen-viewer-bar">
        <span class="screen-viewer-title" title={filePath()}>
          {fileName()}
        </span>
        <span class="screen-viewer-spacer markup-slot" ref={setToolbarSlot} />
        <Show when={!props.markup.marking}>
          <ZoomControls zoom={props.zoom} />
        </Show>
        {/* Right of the zoom controls, so hiding them does not move it from under the cursor. */}
        <Show when={ready()}>
          <button
            ref={markUpButton}
            type="button"
            class="markup-tool"
            title="Comment on parts of the image and send it to the agent"
            aria-pressed={props.markup.marking}
            onClick={() => {
              setError('');
              props.markup.setMarking(!props.markup.marking);
            }}
          >
            Mark up
          </button>
        </Show>
        <IconButton
          icon={<ExternalLinkIcon />}
          title="Open in the system viewer"
          onClick={() => openWithDefaultApp(filePath())}
        />
      </div>
      <Switch>
        <Match when={props.markup.marking && ready()}>
          {(image) => (
            <ImageMarkup
              src={image().dataUrl}
              alt={fileName()}
              shapes={props.markup.shapes}
              toolbarSlot={toolbarSlot()}
              onShapes={props.markup.setShapes}
              error={error()}
              actions={
                <MarkedImageActions
                  source={sourceFromDataUrl(fileName(), image().dataUrl)}
                  shapes={props.markup.shapes}
                  send={props.markup.send}
                  onSent={props.markup.onSent}
                  onError={setError}
                />
              }
              onExit={() => {
                props.markup.setMarking(false);
                // The focused tool just unmounted; keep keyboard users in the viewer.
                markUpButton?.focus();
              }}
            />
          )}
        </Match>
        <Match when={ready()}>
          {(image) => <ZoomStage zoom={props.zoom} src={image().dataUrl} alt={fileName()} />}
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
        {props.markup.marking
          ? `click or drag to comment · Arrow and Pen point things out · ${mod}+Z to undo · Esc to stop marking up`
          : 'scroll or + − to zoom · drag to pan · double-click or 0 to fit'}
      </p>
    </>
  );
}
