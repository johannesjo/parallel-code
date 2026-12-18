import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import {
  createAnchorEffect,
  createHeldSignal,
  type BelowAnchor,
  type HeldSignal,
} from '../lib/floating';
import { AnnotationBubble } from './AnnotationBubble';
import { HOVER_HOLD_MS, placePopover } from './AnnotationMarker';
import { documentStore } from './store';
import type { DocumentAnnotation } from './types';

/** The comment number the pointer rests on in the editor, and its element. */
interface HoveredNumber {
  id: string;
  number: HTMLElement;
}

/** The hover state the editor's comment numbers report into. */
export function createNumberHover(): HeldSignal<HoveredNumber> {
  return createHeldSignal<HoveredNumber>(HOVER_HOLD_MS);
}

interface CommentNumberPreviewProps {
  hover: HeldSignal<HoveredNumber>;
  /** Portalled controls must follow the editor's visibility. */
  visible: boolean;
}

/**
 * The comment, or the question and its answer, behind a number in the
 * editor, shown while the pointer rests on the number: the editor's
 * counterpart of the read view's margin marker. The pointer can cross onto
 * it, and focus inside it (editing the comment) keeps it open.
 */
export function CommentNumberPreview(props: CommentNumberPreviewProps) {
  let pop: HTMLDivElement | undefined;
  const [focused, setFocused] = createSignal(false);
  const shown = createMemo<HoveredNumber | null>(
    (kept) => props.hover.value() ?? (focused() ? kept : null),
    null,
  );
  const annotation = () => {
    const id = shown()?.id;
    return id === undefined ? undefined : documentStore.annotations.find((a) => a.id === id);
  };
  // Kept through the closing fade, so the popover does not empty as it goes.
  const content = createMemo<DocumentAnnotation | undefined>((last) => annotation() ?? last);
  const active = () => props.visible && !!annotation();
  const [pos, setPos] = createSignal<BelowAnchor | null>(null);

  function place() {
    const number = shown()?.number;
    // A number the editor redrew under the pointer is gone without a mouseleave.
    setPos(
      number?.isConnected ? placePopover(number.getBoundingClientRect(), pop?.offsetHeight) : null,
    );
  }
  createAnchorEffect(active, place);
  createEffect(() => {
    if (!active() || !pop) return;
    const observer = new ResizeObserver(place);
    observer.observe(pop);
    onCleanup(() => observer.disconnect());
  });
  // Ending an edit removes the focused field. Chromium reports that with a
  // focusout, the spec with nothing, so look whether focus is still inside.
  createEffect(() => {
    const el = pop;
    if (!focused() || !el) return;
    const observer = new MutationObserver(() => setFocused(el.contains(document.activeElement)));
    observer.observe(el, { childList: true, subtree: true });
    onCleanup(() => observer.disconnect());
  });

  // Bound natively: Escape has to stop here, before the window's shortcuts
  // take it and close more than the preview. The comment's edit field, whose
  // delegated handler would run only after this one, keeps it to end the edit.
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !active() || e.target instanceof HTMLTextAreaElement) return;
    e.stopPropagation();
    shown()?.number.focus();
    setFocused(false);
    props.hover.clear();
  }

  return (
    <Portal>
      <div
        ref={pop}
        class="docws-marker-pop"
        classList={{ 'is-open': active() && pos() !== null }}
        inert={!props.visible}
        role="group"
        aria-label="Comment"
        style={{
          top: `${pos()?.top ?? 0}px`,
          right: `${pos()?.right ?? 0}px`,
          'max-height': `min(60vh, ${pos()?.maxHeight ?? 0}px)`,
        }}
        on:keydown={onKeyDown}
        onMouseEnter={() => props.hover.hold()}
        onMouseLeave={() => props.hover.clear()}
        onFocusIn={() => setFocused(true)}
        onFocusOut={(e) => {
          if (!(e.relatedTarget instanceof Node && pop?.contains(e.relatedTarget)))
            setFocused(false);
        }}
      >
        <Show when={content()} keyed>
          {(annotation) => <AnnotationBubble annotation={annotation} />}
        </Show>
      </div>
    </Portal>
  );
}
