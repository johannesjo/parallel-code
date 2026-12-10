import { Match, Show, Switch, batch, createEffect, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { isUnderAnotherDialog } from '../lib/dialog-stack';
import { invoke } from '../lib/ipc';
import type { MarkupShape } from '../lib/image-markup';
import { errMessage } from '../lib/log';
import { sourceFromDataUrl } from '../lib/marked-image';
import { osPlatform } from '../lib/platform';
import { Dialog } from './Dialog';
import { openWithDefaultApp } from './file-link-menu';
import { IconButton } from './IconButton';
import { ImageMarkup } from './ImageMarkup';
import { MarkedImageActions, type ImageDestination } from './MarkedImageActions';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  ImageIcon,
  PencilIcon,
} from './icons';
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
  /** Browse the supplied images in order, or the selected file's folder. */
  show: (filePath: string, destination?: ImageDestination, imagePaths?: readonly string[]) => void;
  view: () => JSX.Element;
}

/** Electron wraps every IPC rejection in this; the reason after it is what users need. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

function imageDirectory(path: string) {
  const slash = path.lastIndexOf('/');
  const windowsPath = osPlatform === 'win32' || /^[a-z]:[\\/]/i.test(path);
  return path.slice(0, (windowsPath ? Math.max(slash, path.lastIndexOf('\\')) : slash) + 1);
}

type Shown =
  | { status: 'loading'; filePath: string }
  | { status: 'ready'; filePath: string; dataUrl: string }
  | { status: 'error'; filePath: string; message: string };

/** Owns the viewer's state, so any link in the task can open an image in it. */
export function createImageViewer(): ImageViewer {
  const [shown, setShown] = createSignal<Shown>();
  const [marking, setMarking] = createSignal(false);
  const [drafts, setDrafts] = createSignal(new Map<string, MarkupShape[]>());
  const [gallery, setGallery] = createSignal<string[]>([]);
  const [destination, setDestination] = createSignal<ImageDestination>();
  const [actionError, setActionError] = createSignal('');
  const [deliveryStatus, setDeliveryStatus] = createSignal('');
  const zoom = createZoomPan();
  let request = 0;
  const index = () => gallery().indexOf(shown()?.filePath ?? '');
  const shapes = () => drafts().get(shown()?.filePath ?? '') ?? [];
  function setShapes(path: string, next: MarkupShape[]) {
    if (path !== shown()?.filePath) return;
    setDrafts((previous) => {
      const updated = new Map(previous);
      if (next.length) updated.set(path, next);
      else updated.delete(path);
      return updated;
    });
  }

  async function load(filePath: string, listFolder = false) {
    const current = ++request;
    // Open at once; a large image would otherwise make the click feel ignored.
    batch(() => {
      zoom.reset();
      setActionError('');
      setDeliveryStatus('');
      setShown({ status: 'loading', filePath });
    });
    try {
      const dataUrl = await invoke<string>(IPC.ReadImageFile, { filePath });
      if (current !== request) return;
      setShown({ status: 'ready', filePath, dataUrl });
    } catch (err) {
      if (current !== request) return;
      const message = errMessage(err).replace(REMOTE_ERROR_PREFIX, '');
      setShown({ status: 'error', filePath, message });
    }
    if (!listFolder || current !== request) return;
    const names = await invoke<string[]>(IPC.ListSiblingImages, { filePath }).catch(() => []);
    if (current !== request || !Array.isArray(names) || names.length < 2) return;
    const directory = imageDirectory(filePath);
    setGallery(names.map((name) => directory + name));
  }

  function show(filePath: string, target?: ImageDestination, imagePaths?: readonly string[]) {
    const files = [...new Set(imagePaths)];
    const hasCollection = files.length > 1 && files.includes(filePath);
    batch(() => {
      setMarking(false);
      setDrafts(new Map());
      setDestination(target);
      setGallery(hasCollection ? files : [filePath]);
      void load(filePath, !hasCollection);
    });
  }

  function step(delta: number) {
    const files = gallery();
    const current = index();
    if (files.length > 1 && current >= 0)
      void load(files[(current + delta + files.length) % files.length]);
  }

  const close = () => {
    request++;
    batch(() => {
      setMarking(false);
      setDrafts(new Map());
      setGallery([]);
      setActionError('');
      setDeliveryStatus('');
      setShown(undefined);
    });
  };

  function finishDelivery(path: string): boolean {
    if (path !== shown()?.filePath) return false;
    const next = gallery().find((file) => file !== path && drafts().has(file));
    if (!next) {
      close();
      return true;
    }
    batch(() => {
      setShapes(path, []);
      setMarking(true);
      void load(next);
      setDeliveryStatus(destination()?.kind === 'chat' ? 'Added to chat' : 'Sent to agent');
    });
    return false;
  }
  // Markup takes the keys itself; + − 0 would zoom a view it hides.
  createViewerKeys(() => shown()?.status === 'ready' && !marking(), zoomKeys(zoom), zoom.element);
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
        closeOnBackdrop={drafts().size === 0}
        panelStyle={{
          height: '92dvh',
          'max-height': '92dvh',
          'box-sizing': 'border-box',
          padding: '0',
          overflow: 'hidden',
        }}
      >
        <ImageViewerBody
          shown={shown()}
          zoom={zoom}
          index={index()}
          count={gallery().length}
          onStep={step}
          error={actionError()}
          deliveryStatus={deliveryStatus()}
          onError={setActionError}
          markup={{
            marking: marking(),
            shapes: shapes(),
            hasDrafts: drafts().size > 0,
            destination: destination(),
            setMarking,
            setShapes,
          }}
          onClose={close}
          onDelivered={finishDelivery}
        />
      </Dialog>
    ),
  };
}

interface MarkupState {
  marking: boolean;
  shapes: MarkupShape[];
  hasDrafts: boolean;
  setMarking: (marking: boolean) => void;
  setShapes: (path: string, shapes: MarkupShape[]) => void;
  destination: ImageDestination | undefined;
}

function ImageViewerBody(props: {
  shown: Shown | undefined;
  zoom: ZoomPan;
  index: number;
  count: number;
  onStep: (delta: number) => void;
  error: string;
  deliveryStatus: string;
  onError: (message: string) => void;
  markup: MarkupState;
  onClose: () => void;
  onDelivered: (path: string) => boolean;
}) {
  const ready = () => (props.shown?.status === 'ready' ? props.shown : undefined);
  const filePath = () => props.shown?.filePath ?? '';
  const fileName = () => filePath().slice(imageDirectory(filePath()).length);
  const fileError = () =>
    props.shown?.status === 'error'
      ? `Could not show ${fileName()}: ${props.shown.message}`
      : undefined;
  let workspace: HTMLDivElement | undefined;
  let markUpButton: HTMLButtonElement | undefined;
  const canStep = () => props.count > 1 && props.index >= 0;
  const onDelivered = (path: string) => {
    const closed = props.onDelivered(path);
    if (!closed) markUpButton?.focus({ preventScroll: true });
    return closed;
  };
  const stepOnPress = (event: KeyboardEvent, delta: number) => {
    // Holding an arrow should not start a backlog of large IPC image reads.
    if (!event.repeat) props.onStep(delta);
  };
  createViewerKeys(
    canStep,
    {
      ArrowLeft: (event) => stepOnPress(event, -1),
      ArrowRight: (event) => stepOnPress(event, 1),
    },
    () => workspace,
  );
  // A held Escape leaves markup on its first press. Ignore its repeats in this viewer only.
  createEffect(() => {
    if (!props.markup.hasDrafts) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.repeat && !isUnderAnotherDialog(workspace))
        event.preventDefault();
    };
    document.addEventListener('keydown', handler, true);
    onCleanup(() => document.removeEventListener('keydown', handler, true));
  });
  return (
    <div class="image-workspace" ref={workspace}>
      <header class="image-workspace-header">
        <ImageIcon size={18} />
        <h2 class="image-workspace-title" title={filePath()}>
          {fileName()}
        </h2>
        <Show when={canStep()}>
          <div class="image-gallery-nav" role="group" aria-label="Browse images">
            <IconButton
              icon={<ChevronLeftIcon />}
              title="Previous image (←)"
              onClick={() => props.onStep(-1)}
            />
            <span
              class="image-gallery-count"
              role="status"
              aria-label={`Image ${props.index + 1} of ${props.count}`}
            >
              {props.index + 1} / {props.count}
            </span>
            <IconButton
              icon={<ChevronRightIcon />}
              title="Next image (→)"
              onClick={() => props.onStep(1)}
            />
          </div>
        </Show>
        <button
          ref={markUpButton}
          type="button"
          class="markup-button"
          title="Comment on or draw over the image"
          disabled={!ready() && !props.markup.marking}
          aria-pressed={props.markup.marking}
          onClick={() => {
            props.onError('');
            props.markup.setMarking(!props.markup.marking);
          }}
        >
          <PencilIcon /> Mark up
        </button>
        <div class="image-header-actions">
          <IconButton
            icon={<ExternalLinkIcon />}
            title="Open in the system viewer"
            onClick={() => openWithDefaultApp(filePath())}
          />
          <IconButton icon={<CloseIcon />} title="Close image viewer" onClick={props.onClose} />
        </div>
      </header>
      <Switch>
        <Match when={props.markup.marking}>
          <ImageMarkup
            src={ready()?.dataUrl}
            alt={fileName()}
            sourceError={fileError()}
            shapes={props.markup.shapes}
            onShapes={(next) => props.markup.setShapes(filePath(), next)}
            error={props.error}
            status={props.deliveryStatus}
            actions={(imageReady) => (
              <MarkedImageActions
                filePath={filePath()}
                source={sourceFromDataUrl(fileName(), ready()?.dataUrl ?? '')}
                shapes={props.markup.shapes}
                destination={props.markup.destination}
                onDelivered={onDelivered}
                onError={props.onError}
                disabled={!imageReady || !ready()}
              />
            )}
            onExit={() => {
              props.markup.setMarking(false);
              // The focused tool just unmounted; keep keyboard users in the viewer.
              markUpButton?.focus();
            }}
          />
        </Match>
        <Match when={ready()}>
          {(image) => <ZoomStage zoom={props.zoom} src={image().dataUrl} alt={fileName()} />}
        </Match>
        <Match when={fileError()}>
          <div class="screen-viewer-stage image-viewer-status" role="alert">
            <p>{fileError()}</p>
          </div>
        </Match>
        <Match when={props.shown?.status === 'loading'}>
          <div class="screen-viewer-stage image-viewer-status" role="status">
            Loading image…
          </div>
        </Match>
      </Switch>
      <Show when={!props.markup.marking}>
        <div class="image-workspace-footer image-workspace-preview-footer">
          <p
            role={props.error ? 'alert' : undefined}
            tabIndex={props.error ? 0 : undefined}
            classList={{ 'image-workspace-error': !!props.error }}
            style={{ visibility: ready() ? undefined : 'hidden' }}
          >
            {props.error || 'Scroll to zoom · Drag to pan · Double-click to fit'}
          </p>
          <div class="image-header-actions">
            <div class="image-zoom-controls" role="group" aria-label="Zoom">
              <ZoomControls zoom={props.zoom} disabled={!ready()} />
            </div>
            <Show when={props.markup.destination?.kind === 'chat' && ready()}>
              {(image) => (
                <MarkedImageActions
                  filePath={image().filePath}
                  source={sourceFromDataUrl(fileName(), image().dataUrl)}
                  shapes={props.markup.shapes}
                  destination={props.markup.destination}
                  onDelivered={onDelivered}
                  onError={props.onError}
                  hideCopy
                />
              )}
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
