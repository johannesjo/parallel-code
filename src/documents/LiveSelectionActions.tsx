import { createEffect, type Accessor } from 'solid-js';
import type { PageSelection } from '../components/page-selection';
import { createHeldSignal } from '../lib/floating';
import { BlockActions, type BlockActionKind } from './BlockActions';

/** How long the bar outlasts the pointer leaving its block, to let it cross onto the bar. */
const HOVER_HOLD_MS = 100;

interface LiveSelectionActionsProps {
  /** What is selected in the running page, in window coordinates; null when nothing is. */
  selection: Accessor<PageSelection | null>;
  /** The block of the running page under the pointer, read like a selection; null when none is. */
  hover: Accessor<PageSelection | null>;
  /** The column the toolbar's anchor box is positioned in. */
  container: Accessor<HTMLElement | undefined>;
  floatingUiVisible: boolean;
  /** The selection, or else the hovered block, the action was chosen for. */
  onAction: (kind: BlockActionKind, picked: PageSelection) => void;
}

/**
 * Comment and Ask beside a selection made inside the running page, or else
 * beside the block the pointer rests on. The page is a sandboxed frame the app
 * cannot reach into, so the toolbar stands on a hidden box that follows the
 * rectangle the page reported (the editor's selection toolbar does the same).
 */
export function LiveSelectionActions(props: LiveSelectionActionsProps) {
  let box: HTMLDivElement | undefined;
  const hovered = createHeldSignal<PageSelection>(HOVER_HOLD_MS);
  // The page says the pointer left its blocks once it crossed onto the bar,
  // which is outside the frame; the bar stays until the pointer leaves it.
  let onBar = false;
  createEffect(() => {
    const block = props.hover();
    if (block) hovered.set(block);
    else if (!onBar) hovered.clear();
  });
  const target = () => props.selection() ?? hovered.value();
  const anchor = (): HTMLElement | null => {
    const picked = target();
    const column = props.container();
    if (!picked || !column || !box) return null;
    const origin = column.getBoundingClientRect();
    const style = box.style;
    style.left = `${picked.rect.left - origin.left}px`;
    style.top = `${picked.rect.top - origin.top}px`;
    style.width = `${Math.max(1, picked.rect.width)}px`;
    style.height = `${Math.max(1, picked.rect.height)}px`;
    return box;
  };
  return (
    <>
      <div class="docws-sel-anchor" ref={box} aria-hidden="true" />
      <BlockActions
        floatingUiVisible={props.floatingUiVisible}
        anchor={anchor}
        inMargin
        onAction={(kind) => {
          const picked = target();
          // The box the action opens hides the bar, so no mouseleave may reach
          // it; the hover ends here, or the bar would return on this block.
          onBar = false;
          if (!props.hover()) hovered.clear();
          if (picked) props.onAction(kind, picked);
        }}
        onPointer={(inside) => {
          onBar = inside;
          if (inside) hovered.hold();
          else if (!props.hover()) hovered.clear();
        }}
      />
    </>
  );
}
