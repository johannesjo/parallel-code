import type { JSX } from 'solid-js';
import { ChevronDownAltIcon } from './icons';

/**
 * The collapse chevron shared by the task panel's section headers: a native
 * button exposing aria-expanded/aria-controls with the rotated-chevron motion,
 * so the disclosure stays operable from the keyboard. `onPointerDown` stops
 * propagation because each section root focuses its own panel on pointer-down
 * — letting the event reach it would move the focus ring off the toggle the
 * user just pressed.
 */
export function SectionCollapseToggle(props: {
  collapsed: () => boolean;
  controlsId: string;
  showLabel: string;
  hideLabel: string;
  onToggle: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      class="section-collapse-toggle"
      aria-expanded={!props.collapsed()}
      aria-controls={props.controlsId}
      title={props.collapsed() ? props.showLabel : props.hideLabel}
      aria-label={props.collapsed() ? props.showLabel : props.hideLabel}
      onClick={() => {
        const controlsId = props.controlsId;
        props.onToggle();
        // Toggling reparents the section body — the panel tree rebuilds around
        // the header — and Chromium drops native focus when an element moves,
        // which would let TaskPanel's setTimeout(0) auto-focus steal the
        // keyboard (the section no longer contains the focus it had). Solid
        // flushes DOM in the microtask, so the replacement toggle is findable
        // by aria-controls; restoring it here beats that timer.
        queueMicrotask(() => {
          if (document.activeElement === document.body) {
            document.querySelector<HTMLElement>(`button[aria-controls="${controlsId}"]`)?.focus();
          }
        });
      }}
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '18px',
        height: '18px',
        padding: '0',
        background: 'transparent',
        border: 'none',
        'border-radius': 'var(--radius-sm)',
        color: 'inherit',
        cursor: 'pointer',
        'flex-shrink': '0',
      }}
    >
      <ChevronDownAltIcon
        size={12}
        style={{
          'flex-shrink': '0',
          transform: props.collapsed() ? 'rotate(-90deg)' : 'none',
          transition: 'transform var(--motion-fast) var(--ease-out)',
        }}
      />
    </button>
  );
}
