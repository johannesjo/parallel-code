import type { JSX } from 'solid-js';
import { ChevronDownAltIcon } from './icons';

/** The chevron of a fold: points down while open, to the right while folded. */
export function FoldChevron(props: { open: boolean; size?: number }) {
  return (
    <ChevronDownAltIcon
      size={props.size ?? 12}
      class="sidebar-fold-chevron"
      style={{ transform: props.open ? 'none' : 'rotate(-90deg)' }}
    />
  );
}

/** One quiet sidebar row that stands for the rows folded behind it, and shows them on a click. */
export function SidebarFold(props: {
  /** Names the element that holds the folded rows. */
  controls: string;
  shown: boolean;
  /** What is folded, such as `2 archived`. */
  label: JSX.Element;
  title: string;
  /** Beneath a sub-task's coordinator, in line with the sub-tasks. */
  indented?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      class="sidebar-fold"
      classList={{ indented: props.indented }}
      aria-expanded={props.shown}
      aria-controls={props.controls}
      title={props.title}
      onClick={() => props.onToggle()}
    >
      <span class="sidebar-lane">
        <FoldChevron open={props.shown} size={10} />
      </span>
      {props.label}
    </button>
  );
}
