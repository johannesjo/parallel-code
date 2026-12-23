import { warn, errMessage } from '../../lib/log';

export const EDITABLE = 'textarea, input, [contenteditable="true"]';

/**
 * Put a finished selection on the clipboard the way a terminal does. The chat log
 * rebuilds itself while the agent streams, so a selection can disappear before the
 * user reaches a copy shortcut.
 *
 * Returns a teardown function.
 */
export function enableCopyOnSelect(root: HTMLElement): () => void {
  const onMouseUp = () => {
    disarm();
    const selection = document.getSelection();
    if (!selection?.anchorNode || !root.contains(selection.anchorNode)) return;
    const text = selection.toString();
    if (!text.trim()) return;
    void navigator.clipboard.writeText(text).catch((err: unknown) => {
      warn('chat', 'Copy on select failed', { error: errMessage(err) });
    });
  };
  const disarm = () => {
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('dragstart', disarm);
  };
  // A drag belongs to where it started, and can end anywhere in the window.
  const onMouseDown = (event: Event) => {
    disarm();
    const target = event.target;
    // Selecting inside the composer usually precedes replacing or cutting that
    // draft, so leave whatever the user is about to paste on the clipboard.
    // The host's cards behave as they do outside the chat.
    if (target instanceof Element && target.closest(`${EDITABLE}, .chat-cards`)) return;
    window.addEventListener('mouseup', onMouseUp);
    // Dragging selected text or a link ends without a mouseup, so a later one is not ours.
    window.addEventListener('dragstart', disarm);
  };
  root.addEventListener('mousedown', onMouseDown);
  return () => {
    root.removeEventListener('mousedown', onMouseDown);
    disarm();
  };
}
