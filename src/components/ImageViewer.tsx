import { Show, batch, createSignal } from 'solid-js';
import type { JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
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
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, ExternalLinkIcon, ImageIcon } from './icons';
import { createViewerKeys } from './zoom-stage';

/** An image file a link pointed at, shown full-window over the task, ready to mark up. */
export interface ImageViewer {
  /** Browse the supplied images in order, or the selected file's folder. */
  show: (filePath: string, destination?: ImageDestination, imagePaths?: readonly string[]) => void;
  view: () => JSX.Element;
}

/** Electron wraps every IPC rejection in this; the reason after it is what users need. */
export const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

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
  const [drafts, setDrafts] = createSignal(new Map<string, MarkupShape[]>());
  const [gallery, setGallery] = createSignal<string[]>([]);
  const [destination, setDestination] = createSignal<ImageDestination>();
  const [actionError, setActionError] = createSignal('');
  const [deliveryStatus, setDeliveryStatus] = createSignal('');
  const [message, setMessage] = createSignal('');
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
      setDrafts(new Map());
      setMessage('');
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
      setDrafts(new Map());
      setMessage('');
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
      setMessage('');
      void load(next);
      setDeliveryStatus(destination()?.kind === 'chat' ? 'Added to chat' : 'Sent to agent');
    });
    return false;
  }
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
        fullWindow
        // A stroke that slips onto the backdrop must not throw the drawing away.
        closeOnBackdrop={drafts().size === 0 && !message().trim()}
        panelStyle={{
          height: '92%',
          'max-height': '92%',
          'box-sizing': 'border-box',
          padding: '0',
          overflow: 'hidden',
        }}
      >
        <ImageViewerBody
          shown={shown()}
          index={index()}
          count={gallery().length}
          onStep={step}
          error={actionError()}
          deliveryStatus={deliveryStatus()}
          onError={setActionError}
          markup={{
            shapes: shapes(),
            destination: destination(),
            message: message(),
            setShapes,
            setMessage,
          }}
          onClose={close}
          onDelivered={finishDelivery}
        />
      </Dialog>
    ),
  };
}

interface MarkupState {
  shapes: MarkupShape[];
  setShapes: (path: string, shapes: MarkupShape[]) => void;
  destination: ImageDestination | undefined;
  /** Sent with the image to a terminal agent; a chat has its own composer. */
  message: string;
  setMessage: (message: string) => void;
}

function ImageViewerBody(props: {
  shown: Shown | undefined;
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
  const canStep = () => props.count > 1 && props.index >= 0;
  const onDelivered = (path: string) => {
    const closed = props.onDelivered(path);
    // The next image loads with Send disabled; keep keyboard users on the image.
    if (!closed) workspace?.querySelector<HTMLElement>('.markup-stage')?.focus();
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
  return (
    <div class="image-workspace" ref={workspace}>
      <ImageMarkup
        initialTool="view"
        src={ready()?.dataUrl}
        alt={fileName()}
        sourceError={fileError()}
        shapes={props.markup.shapes}
        onShapes={(next) => props.markup.setShapes(filePath(), next)}
        error={props.error}
        status={props.deliveryStatus}
        onExit={props.onClose}
        heading={
          <>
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
          </>
        }
        actions={(imageReady) => (
          <>
            <MarkedImageActions
              filePath={filePath()}
              source={sourceFromDataUrl(fileName(), ready()?.dataUrl ?? '')}
              shapes={props.markup.shapes}
              destination={props.markup.destination}
              message={props.markup.message}
              onDelivered={onDelivered}
              onError={props.onError}
              disabled={!imageReady || !ready()}
            />
            <IconButton
              icon={<ExternalLinkIcon />}
              title="Open in the system viewer"
              onClick={() => openWithDefaultApp(filePath())}
            />
            <IconButton icon={<CloseIcon />} title="Close image viewer" onClick={props.onClose} />
          </>
        )}
        notesFooter={
          <Show when={props.markup.destination?.kind === 'agent'}>
            <textarea
              class="input-field markup-message"
              aria-label="Message to the agent"
              placeholder="Message to the agent (optional)"
              rows={2}
              value={props.markup.message}
              onInput={(event) => props.markup.setMessage(event.currentTarget.value)}
              onKeyDown={(event) => {
                // Leaves the field like a comment's does; closing here would drop the message.
                if (event.key !== 'Escape' || event.isComposing) return;
                event.preventDefault();
                workspace?.querySelector<HTMLElement>('.markup-stage')?.focus();
              }}
            />
          </Show>
        }
      />
    </div>
  );
}
