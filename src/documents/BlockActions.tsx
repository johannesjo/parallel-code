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

interface BlockActionsProps {
  floatingUiVisible?: boolean;
  ref?: (toolbar: HTMLSpanElement) => void;
  /** The block the toolbar belongs to, on screen; null keeps the bar away. */
  anchor: Accessor<HTMLElement | null>;
  /** Use the selected lines when the native range covers part of a block or several blocks. */
  selectionRect?: () => DOMRect | undefined;
  viewport?: Accessor<HTMLElement | undefined>;
  /** A page's § button and markers sit on the right; its toolbar takes the left. */
  alignLeft?: boolean;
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
 * is more room there, outside any authored CSS that could clip it.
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
    const top = Math.max(scroll?.top ?? 0, 0);
    const bottom = Math.min(scroll?.bottom ?? window.innerHeight, window.innerHeight);
    if (rect.height && (rect.bottom <= top || rect.top >= bottom)) return setStyle(null);

    const { width, height } = toolbar.getBoundingClientRect();
    const left = Math.max(scroll?.left ?? 0, 0) + INSET;
    const right = Math.min(scroll?.right ?? window.innerWidth, window.innerWidth) - INSET;
    const preferred = props.alignLeft ? rect.left : rect.right - width - INSET;
    const x = Math.max(left, Math.min(preferred, right - width));
    const above = rect.top - top;
    const below = bottom - rect.bottom;
    const y = above >= height || above >= below ? rect.top - height : rect.bottom;
    setStyle({ top: `${Math.max(top, Math.min(y, bottom - height))}px`, left: `${x}px` });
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
                  if (props.keepsComposer?.()) e.preventDefault();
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
