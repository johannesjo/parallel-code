import { EDITABLE } from './copy-on-select';

/** The transcript, the side answers, the status row, and the approval cards and queue above
 *  the message box: a selection started in one of these ends at its edge. */
const AREAS = '.chat-scroll, .chat-aside-log, .chat-status, .chat-composer-dock';

interface CaretPoint {
  node: Node;
  offset: number;
}

/**
 * Keep a text selection dragged out of the chat `root` inside it. Over anything outside, the
 * browser moves the selection's end to whatever text it finds there, which for a sidebar or
 * title bar comes before the chat in the document and so selects every earlier message.
 * `user-select` cannot prevent that: Chromium does not implement `contain`.
 *
 * Returns a teardown function.
 */
export function containSelection(root: HTMLElement): () => void {
  let drag: AbortController | undefined;
  const stop = () => drag?.abort();

  function onMouseDown(press: MouseEvent) {
    stop();
    const target = press.target;
    // A text field keeps its own selection.
    if (press.button !== 0 || !(target instanceof Element) || target.closest(EDITABLE)) return;
    const area = target.closest<HTMLElement>(AREAS) ?? root;
    drag = new AbortController();
    const { signal } = drag;
    let pointer = press;
    let lastInside: CaretPoint | undefined;
    // A press on the scrollbar starts none, and must not change an existing one.
    let selecting = false;
    area.addEventListener('selectstart', () => (selecting = true), { signal });

    function contain() {
      const selection = selecting ? document.getSelection() : null;
      if (!selection?.focusNode || !area.contains(selection.anchorNode)) return;
      const focus = { node: selection.focusNode, offset: selection.focusOffset };
      const escaped = !area.contains(focus.node);
      const nearest = nearestPoint(area, pointer);
      // Over the composer, auto-scroll goes on but Chromium leaves the selection behind, so
      // a pointer outside always needs the lookup, even when the selection did not escape.
      const outside = nearest.x !== pointer.clientX || nearest.y !== pointer.clientY;
      // Something can cover the edge, such as the "Latest" button: keep the last good end.
      const end = escaped || outside ? (caretAt(area, nearest) ?? lastInside) : focus;
      if (!end || !area.contains(end.node)) return;
      lastInside = end;
      if (end.node !== focus.node || end.offset !== focus.offset)
        selection.extend(end.node, end.offset);
    }
    // Auto-scroll moves the selection every frame without a mouse event, always before
    // animation frame callbacks, so correcting it here never paints the wrong selection.
    function onFrame() {
      if (signal.aborted) return;
      contain();
      requestAnimationFrame(onFrame);
    }
    requestAnimationFrame(onFrame);

    window.addEventListener(
      'mousemove',
      (event) => {
        // The release was lost, e.g. to another window.
        if (event.buttons === 0) stop();
        else pointer = event;
      },
      { signal },
    );
    // Capture, so that copy-on-select sees the corrected selection.
    window.addEventListener(
      'mouseup',
      (event) => {
        pointer = event;
        contain();
        stop();
      },
      { signal, capture: true },
    );
    // Dragging already selected text ends without a mouseup.
    window.addEventListener('dragstart', stop, { signal });
  }

  root.addEventListener('mousedown', onMouseDown);
  return () => {
    stop();
    root.removeEventListener('mousedown', onMouseDown);
  };
}

/** The pointer's position, moved to the edge of `area` when it is outside. */
function nearestPoint(area: HTMLElement, pointer: MouseEvent) {
  const { left, top } = area.getBoundingClientRect();
  return {
    x: Math.min(Math.max(pointer.clientX, left + 1), left + area.clientWidth - 1),
    y: Math.min(Math.max(pointer.clientY, top + 1), top + area.clientHeight - 1),
  };
}

function caretAt(area: HTMLElement, point: { x: number; y: number }): CaretPoint | undefined {
  // The phone UI shares this view, and Safari before 18.4 lacks the lookup.
  if (!('caretPositionFromPoint' in document)) return undefined;
  const caret = document.caretPositionFromPoint(point.x, point.y);
  if (!caret || !area.contains(caret.offsetNode)) return undefined;
  // In a text field the offset counts its characters, which a document selection cannot use.
  if (caret.offsetNode instanceof Element && caret.offsetNode.matches(EDITABLE)) return undefined;
  return { node: caret.offsetNode, offset: caret.offset };
}
