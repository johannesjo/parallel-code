import { Show, createSignal, onCleanup } from 'solid-js';
import type { ChatImage } from '../../electron/shared/agent-chat-types';
import type { MarkupShape } from '../lib/image-markup';
import { errMessage } from '../lib/log';
import { copyMarkup, renderMarkup, type SourceImage } from '../lib/marked-image';

/** Delivers a marked-up image, its comments remembered on it, to an agent. */
export type SendImage = (image: ChatImage) => Promise<void>;

/** How long "Copied" replaces the copy button's label. */
const COPIED_MS = 1500;

/** Send to agent, where the viewer has one to send to, and Copy image. */
export function MarkedImageActions(props: {
  source: SourceImage;
  shapes: MarkupShape[];
  send: SendImage | undefined;
  onSent: () => void;
  onError: (message: string) => void;
}) {
  const [sending, setSending] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

  const send = async (deliver: SendImage) => {
    // Rendering a large screenshot takes a moment; a second click must not send twice.
    if (sending()) return;
    setSending(true);
    props.onError('');
    try {
      await deliver(await renderMarkup(props.source, props.shapes));
      props.onSent();
    } catch (err) {
      props.onError(`Could not send: ${errMessage(err)}`);
    } finally {
      setSending(false);
    }
  };
  const copy = async () => {
    props.onError('');
    try {
      await copyMarkup(props.source, props.shapes);
      setCopied(true);
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopied(false), COPIED_MS);
    } catch (err) {
      props.onError(`Could not copy: ${errMessage(err)}`);
    }
  };

  return (
    <>
      <button
        type="button"
        class="btn-secondary markup-copy"
        data-copied={copied() ? '' : undefined}
        onClick={() => void copy()}
      >
        {copied() ? 'Copied' : 'Copy image'}
      </button>
      <Show when={props.send}>
        {(deliver) => (
          <button
            type="button"
            class="btn-primary markup-send"
            disabled={sending()}
            onClick={() => void send(deliver())}
          >
            {sending() ? 'Sending…' : 'Send to agent'}
          </button>
        )}
      </Show>
    </>
  );
}
