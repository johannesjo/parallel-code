import { Show, createSignal, onCleanup } from 'solid-js';
import type { ChatImage } from '../../electron/shared/agent-chat-types';
import type { MarkupShape } from '../lib/image-markup';
import { errMessage } from '../lib/log';
import { copyMarkup, renderMarkup, type SourceImage } from '../lib/marked-image';
import { CheckIcon, CopyIcon, PlusIcon, SendIcon } from './icons';

export interface ImageDestination {
  kind: 'chat' | 'agent';
  /** `message` is the terminal agent's text to go with the image; chat has its own composer. */
  deliver: (image: ChatImage, message?: string) => Promise<void>;
  reveal?: () => void;
}

/** How long "Copied" replaces the copy button's label. */
const COPIED_MS = 1500;

/** Attach to a chat draft or send to a terminal agent, with an optional copy action. */
export function MarkedImageActions(props: {
  filePath: string;
  source: SourceImage;
  shapes: MarkupShape[];
  destination: ImageDestination | undefined;
  /** Text for a terminal agent to read with the image. */
  message?: string;
  /** Returns true when the viewer closed and the destination can take focus. */
  onDelivered: (filePath: string) => boolean;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [delivering, setDelivering] = createSignal(false);
  const [copying, setCopying] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let live = true;
  onCleanup(() => {
    live = false;
    clearTimeout(copiedTimer);
  });

  const deliver = async (destination: ImageDestination) => {
    // Rendering a large screenshot takes a moment; a second click must not send twice.
    if (delivering()) return;
    const filePath = props.filePath;
    setDelivering(true);
    props.onError('');
    try {
      const image = await renderMarkup(props.source, props.shapes);
      if (!live) return;
      await destination.deliver(image, props.message);
      if (!live) return;
      if (props.onDelivered(filePath)) destination.reveal?.();
    } catch (err) {
      if (live)
        props.onError(
          `Could not ${destination.kind === 'chat' ? 'add to chat' : 'send'}: ${errMessage(err)}`,
        );
    } finally {
      setDelivering(false);
    }
  };
  const copy = async () => {
    if (copying()) return;
    setCopying(true);
    props.onError('');
    try {
      await copyMarkup(props.source, props.shapes);
      if (!live) return;
      setCopied(true);
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(false), COPIED_MS);
    } catch (err) {
      if (live) props.onError(`Could not copy: ${errMessage(err)}`);
    } finally {
      setCopying(false);
    }
  };

  return (
    <>
      <button
        type="button"
        class="markup-button markup-copy"
        disabled={props.disabled || copying() || delivering()}
        data-copied={copied() ? '' : undefined}
        onClick={() => void copy()}
      >
        {copied() ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">
          {copying() ? 'Copying…' : copied() ? 'Copied' : 'Copy image'}
        </span>
      </button>
      <Show when={props.destination}>
        {(target) => (
          <button
            type="button"
            class="markup-button markup-primary markup-send"
            disabled={props.disabled || delivering() || copying()}
            onClick={() => void deliver(target())}
          >
            <Show when={target().kind === 'chat'} fallback={<SendIcon />}>
              <PlusIcon />
            </Show>
            <span aria-live="polite">
              {target().kind === 'chat'
                ? delivering()
                  ? 'Adding…'
                  : 'Add to chat'
                : delivering()
                  ? 'Sending…'
                  : 'Send to agent'}
            </span>
          </button>
        )}
      </Show>
    </>
  );
}
