import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  type Accessor,
  type Component,
  type JSX,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import { createAnchorEffect } from '../lib/floating';
import type { ComposerMode } from './store';
import { GitGraphIcon, NoteIcon, PencilIcon, QuestionIcon } from '../components/icons';

/** Passage actions; direct editing is an explicit option in the composer. */
export type BlockActionKind = Exclude<ComposerMode, 'task'>;

interface BlockAction {
  kind: BlockActionKind;
  title: string;
  /** The key that does the same on a selected passage, in the workspace. */
  shortcut?: string;
  /** The action's glyph, the app's shared icon-module component for it. */
  icon: Component<{ size?: number | string }>;
}

/** Labeled passage actions. */
export const BLOCK_ACTIONS: readonly BlockAction[] = [
  {
    kind: 'proposals',
    title: 'Rewrite with AI',
    icon: GitGraphIcon,
  },
  {
    kind: 'note',
    title: 'Add comment',
    shortcut: 'C',
    icon: NoteIcon,
  },
  {
    kind: 'question',
    title: 'Ask about this passage',
    shortcut: 'A',
    icon: QuestionIcon,
  },
];

/** One action's glyph, shared by the block toolbar and composer. */
export function ActionIcon(props: { kind: BlockActionKind }) {
  const icon = () => BLOCK_ACTIONS.find((a) => a.kind === props.kind)?.icon;
  return (
    <Show when={icon()} keyed>
      {(Icon) => <Icon size={14} />}
    </Show>
  );
}

/** Just inside the block's right edge, level with the markdown column's own inset. */
const RIGHT_INSET = 6;

interface BlockActionsProps {
  floatingUiVisible?: boolean;
  compact: boolean;
  ref: (toolbar: HTMLSpanElement) => void;
  /** The block the toolbar belongs to, on screen; null keeps the bar away. */
  anchor: Accessor<HTMLElement | null>;
  /** A page's § button and markers sit on the right; its toolbar takes the left. */
  alignLeft?: boolean;
  onAction: (kind: BlockActionKind) => void;
  /** Edits the block's source in place; offered only while the reader's Edit is on. */
  onEdit?: () => void;
  /**
   * Whether a press keeps the focus where it is: over the passage of an open
   * composer, an action switches its mode and takes its text along, and the
   * press must not read as leaving it.
   */
  keepsComposer?: () => boolean;
  /** The pointer moved onto (true) or off (false) the bar itself. */
  onPointer: (inside: boolean) => void;
}

/**
 * Actions for the selected passage, or the block under the pointer.
 * Choosing an action opens the composer; selection itself keeps focus in the prose. One
 * bar serves every block, floating over the window with its bottom edge on
 * the block's top edge: in the gap above the prose, where a click meant for
 * the passage cannot land on an icon, and out of reach of a page whose own
 * CSS clips what its elements contain.
 */
export function BlockActions(props: BlockActionsProps) {
  const [style, setStyle] = createSignal<JSX.CSSProperties | null>(null);
  let toolbar: HTMLSpanElement | undefined;
  const open = () => props.floatingUiVisible !== false && props.anchor() !== null;
  function place() {
    const block = props.anchor();
    if (!block) return setStyle(null);
    const rect = block.getBoundingClientRect();
    const scroll = block.closest('.docws-scroll')?.getBoundingClientRect();
    const top = Math.max(scroll?.top ?? 0, 0);
    const bottom = Math.min(scroll?.bottom ?? window.innerHeight, window.innerHeight);
    if (rect.height && (rect.bottom <= top || rect.top >= bottom)) return setStyle(null);
    const rightEdge = Math.min(scroll?.right ?? window.innerWidth, window.innerWidth);
    // In the reading margin, or above the passage on an edge-to-edge HTML page.
    const inMargin =
      props.compact &&
      rect.right + (toolbar?.offsetWidth || 28) <= rightEdge &&
      !block.querySelector('.docws-marker');
    const y = inMargin ? Math.max(top, rect.top) : Math.max(top + 32, rect.top);
    if (inMargin) return setStyle({ top: `${y}px`, left: `${rect.right}px`, transform: 'none' });
    setStyle(
      props.alignLeft
        ? { top: `${y}px`, left: `${Math.max(scroll?.left ?? 0, rect.left)}px` }
        : {
            top: `${y}px`,
            right: `${window.innerWidth - Math.min(rightEdge, rect.right) + RIGHT_INSET}px`,
          },
    );
  }
  createAnchorEffect(open, place);
  createEffect(() => {
    const anchor = props.anchor();
    if (!open() || !anchor) return;
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    onCleanup(() => observer.disconnect());
  });
  return (
    <Portal>
      <span
        ref={(el) => {
          toolbar = el;
          props.ref(el);
        }}
        class="docws-block-actions"
        inert={props.floatingUiVisible === false}
        classList={{ 'is-open': open() && style() !== null, 'is-compact': props.compact }}
        role="toolbar"
        aria-label="Block actions"
        style={{
          ...style(),
          visibility: props.floatingUiVisible === false ? 'hidden' : undefined,
          transition: props.floatingUiVisible === false ? 'none' : undefined,
        }}
        onMouseEnter={() => props.onPointer(true)}
        onMouseLeave={() => props.onPointer(false)}
      >
        <For
          each={
            props.compact ? BLOCK_ACTIONS.filter((action) => action.kind === 'note') : BLOCK_ACTIONS
          }
        >
          {(action) => (
            <button
              type="button"
              class="docws-block-action"
              data-kind={action.kind}
              aria-label={action.title}
              aria-keyshortcuts={action.shortcut}
              title={action.shortcut ? `${action.title} (${action.shortcut})` : undefined}
              onMouseDown={(e) => {
                if (props.keepsComposer?.()) e.preventDefault();
              }}
              onClick={(e) => {
                e.stopPropagation();
                props.onAction(action.kind);
              }}
            >
              <ActionIcon kind={action.kind} />
              <span>
                {action.kind === 'proposals'
                  ? 'Rewrite'
                  : action.kind === 'question'
                    ? 'Ask'
                    : 'Comment'}
              </span>
            </button>
          )}
        </For>
        <Show when={props.onEdit}>
          {(edit) => (
            <button
              type="button"
              class="docws-block-action"
              data-kind="edit"
              aria-label="Edit passage"
              title="Edit passage (or double-click it)"
              onClick={(e) => {
                e.stopPropagation();
                edit()();
              }}
            >
              <PencilIcon size={14} />
              <span>Edit</span>
            </button>
          )}
        </Show>
      </span>
    </Portal>
  );
}
