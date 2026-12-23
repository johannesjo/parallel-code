import { createSignal, onCleanup } from 'solid-js';
import { errMessage, warn as logWarn } from '../../lib/log';

/** Copies a text a card shows, and says so for a moment. */
export function CopyButton(props: { text: string; class: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = () => {
    navigator.clipboard.writeText(props.text).then(
      () => {
        setCopied(true);
        clearTimeout(timer);
        timer = setTimeout(() => setCopied(false), 2000);
      },
      (error: unknown) => logWarn('cards', 'Copy failed', { error: errMessage(error) }),
    );
  };
  return (
    <button type="button" class={`slot-copy ${props.class}`} onClick={copy}>
      {copied() ? 'Copied' : 'Copy'}
    </button>
  );
}
