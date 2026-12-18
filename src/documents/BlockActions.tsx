import {
  For,
  createEffect,
  createSignal,
  onCleanup,
  type Accessor,
  type Component,
  type JSX,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import { createAnchorEffect } from '../lib/floating';
import { NoteIcon, QuestionIcon } from '../components/icons';
import { keepOpen } from './press';

/** Passage actions: Comment keeps a note on the passage; Ask has an agent answer a question beside it. */
export type BlockActionKind = 'note' | 'ask';

interface BlockAction {
  kind: BlockActionKind;
  title: string;
  /** The button's text. */
  label: string;
  /** The key that does the same on a selected passage, in the workspace. */
  shortcut?: string;
  /** The action's glyph, the app's shared icon-module component for it. */
  icon: Component<{ size?: number | string }>;
}

/** Labeled passage actions. */
export const BLOCK_ACTIONS: readonly BlockAction[] = [
  {
    kind: 'note',
    title: 'Add comment',
    label: 'Comment',
    shortcut: 'C',
    icon: NoteIcon,
  },
  {
    kind: 'ask',
    title: 'Ask the agent',
    label: 'Ask',
    shortcut: 'A',
    icon: QuestionIcon,
  },
];

const INSET = 6;
/** Room between a bar in the margin and its passage: clear of the hover outline. */
const MARGIN_GAP = 8;

interface Pane {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * In the margin left of the passage, beside its first line: centred on a line
 * shorter than the bar, level with the top of a taller passage. Null when the
 * pane leaves no room there.
 */
function besideInMargin(block: HTMLElement, rect: DOMRect, bar: DOMRect, pane: Pane) {
  // A list's bullets stand outside its items, in the list's own box.
  const list = block.closest('ul, ol')?.getBoundingClientRect().left ?? Infinity;
  const column = Math.min(rect.left, block.getBoundingClientRect().left, list);
  const x = column - MARGIN_GAP - bar.width;
  if (x < pane.left) return null;
  return { x, y: rect.top + Math.min(0, (rect.height - bar.height) / 2) };
}

/** Above the passage, or below it when there is more room there. */
function aboveOrBelow(rect: DOMRect, bar: DOMRect, pane: Pane, alignLeft: boolean) {
  const preferred = alignLeft ? rect.left : rect.right - bar.width - INSET;
  const x = Math.max(pane.left, Math.min(preferred, pane.right - bar.width));
  const above = rect.top - pane.top;
  const below = pane.bottom - rect.bottom;
  return { x, y: above >= bar.height || above >= below ? rect.top - bar.height : rect.bottom };
}

interface BlockActionsProps {
  floatingUiVisible?: boolean;
  ref?: (toolbar: HTMLSpanElement) => void;
  /** The block the toolbar belongs to, on screen; null keeps the bar away. */
  anchor: Accessor<HTMLElement | null>;
  /** Use the selected lines when the native range covers part of a block or several blocks. */
  selectionRect?: () => DOMRect | undefined;
  viewport?: Accessor<HTMLElement | undefined>;
  /**
   * Stand in the left margin beside the passage, where the pointer reaches it
   * without crossing other text, when the pane leaves room; above it, at its
   * left, otherwise. For a page, whose § button and markers take the right.
   */
  inMargin?: boolean;
  /** The keys that do the same where the plain letter would type (the editor); `C` and `A` otherwise. */
  shortcuts?: Partial<Record<BlockActionKind, string>>;
  onAction: (kind: BlockActionKind) => void;
  /**
   * Whether a press keeps the focus where it is: over the passage of an open
   * composer, an action switches its mode and takes its text along, and the
   * press must not read as leaving it.
   */
  keepsComposer?: () => boolean;
  /** The pointer moved onto (true) or off (false) the bar itself. */
  onPointer?: (inside: boolean) => void;
}

/**
 * Actions for the selected passage, or the block under the pointer.
 * Choosing an action opens the composer; selection itself keeps focus in the prose. One
 * bar serves every block. It sits above the selected lines, or below if there
 * is more room there (on a page, in the margin beside them when it fits),
 * outside any authored CSS that could clip it.
 */
export function BlockActions(props: BlockActionsProps) {
  const [style, setStyle] = createSignal<JSX.CSSProperties | null>(null);
  const open = () => props.floatingUiVisible !== false && props.anchor() !== null;
  let toolbar: HTMLSpanElement | undefined;
  const viewport = (block: HTMLElement) =>
    props.viewport?.() ?? block.closest('.docws-scroll, .docws-main');

  function place() {
    const block = props.anchor();
    if (!block || !toolbar) return setStyle(null);
    const rect = props.selectionRect?.() ?? block.getBoundingClientRect();
    const scroll = viewport(block)?.getBoundingClientRect();
    const pane: Pane = {
      top: Math.max(scroll?.top ?? 0, 0),
      bottom: Math.min(scroll?.bottom ?? window.innerHeight, window.innerHeight),
      left: Math.max(scroll?.left ?? 0, 0) + INSET,
      right: Math.min(scroll?.right ?? window.innerWidth, window.innerWidth) - INSET,
    };
    if (rect.height && (rect.bottom <= pane.top || rect.top >= pane.bottom)) return setStyle(null);
    const bar = toolbar.getBoundingClientRect();
    const { x, y } =
      (props.inMargin && besideInMargin(block, rect, bar, pane)) ||
      aboveOrBelow(rect, bar, pane, !!props.inMargin);
    const top = Math.max(pane.top, Math.min(y, pane.bottom - bar.height));
    setStyle({ top: `${top}px`, left: `${x}px` });
  }
  createAnchorEffect(open, place);
  createEffect(() => {
    const anchor = props.anchor();
    if (!open() || !anchor) return;
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    const pane = viewport(anchor);
    if (pane) observer.observe(pane);
    if (toolbar) observer.observe(toolbar);
    onCleanup(() => observer.disconnect());
  });
  return (
    <Portal>
      <span
        ref={(el) => {
          toolbar = el;
          props.ref?.(el);
        }}
        class="docws-block-actions"
        inert={props.floatingUiVisible === false}
        classList={{ 'is-open': open() && style() !== null }}
        role="toolbar"
        aria-label="Block actions"
        style={{
          ...style(),
          visibility: props.floatingUiVisible === false ? 'hidden' : undefined,
          transition: props.floatingUiVisible === false ? 'none' : undefined,
        }}
        onMouseEnter={() => props.onPointer?.(true)}
        onMouseLeave={() => props.onPointer?.(false)}
      >
        <For each={BLOCK_ACTIONS}>
          {(action) => {
            const keys = () => props.shortcuts?.[action.kind] ?? action.shortcut;
            return (
              <button
                type="button"
                class="docws-block-action"
                data-kind={action.kind}
                aria-label={action.title}
                aria-keyshortcuts={keys()}
                title={keys() ? `${action.title} (${keys()})` : undefined}
                onMouseDown={(e) => {
                  if (props.keepsComposer?.()) keepOpen(e);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onAction(action.kind);
                }}
              >
                <action.icon size={14} />
                <span>{action.label}</span>
              </button>
            );
          }}
        </For>
      </span>
    </Portal>
  );
}
