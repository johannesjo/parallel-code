import { Show, createContext, createResource, useContext, type JSX } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { isImagePath } from '../../../electron/shared/image-file';
import { invoke } from '../../lib/ipc';
import { resolveLinkedFile } from '../../lib/linked-files';
import { errMessage, warn as logWarn } from '../../lib/log';
import { createImageViewer } from '../ImageViewer';

interface CardImageContext {
  /** Relative paths in card items are read from here: the task's worktree. */
  root?: string;
  open?: (filePath: string) => void;
}

const CardImages = createContext<CardImageContext>({});

/**
 * Lets card items show image previews that open full size. The viewer lives
 * here, outside the popover, so a click in it closing the popover can't take
 * the viewer with it.
 */
export function CardImageViewer(props: {
  root?: string;
  /** Runs as an image opens: a popover closes, so its Escape and outside-click don't fight the viewer's. */
  onOpen?: () => void;
  children: JSX.Element;
}) {
  const viewer = createImageViewer();
  return (
    <CardImages.Provider
      value={{
        // A getter, so a task whose worktree moves reads the new one.
        get root() {
          return props.root;
        },
        open: (filePath) => {
          props.onOpen?.();
          viewer.show(filePath);
        },
      }}
    >
      {props.children}
      {viewer.view()}
    </CardImages.Provider>
  );
}

function readImage(filePath: string): Promise<string> {
  return invoke<string>(IPC.ReadImageFile, { filePath }).catch((error: unknown) => {
    // A path the agent named but never wrote is common; the row still shows it.
    logWarn('cards', 'No preview for a linked image', { error: errMessage(error) });
    throw error;
  });
}

/**
 * A small preview of the image a card item names; nothing for other files.
 * Its box holds its height while the image loads, so rows below don't jump;
 * an unreadable image drops the box and leaves the path.
 */
export function CardImagePreview(props: { path: string }) {
  const images = useContext(CardImages);
  const file = () =>
    isImagePath(props.path) ? resolveLinkedFile(props.path, images.root) : undefined;
  const [src] = createResource(file, readImage);
  // shortcut: each mount reads the whole image again — a thumbnail IPC if large screenshots lag
  return (
    <Show when={file() && src.state !== 'errored'}>
      <button
        type="button"
        class="slot-item-preview"
        title="Open image"
        disabled={!images.open || src.state !== 'ready'}
        onClick={() => {
          const target = file();
          if (target) images.open?.(target);
        }}
      >
        <Show when={src.state === 'ready' && src()}>{(url) => <img src={url()} alt="" />}</Show>
      </button>
    </Show>
  );
}
