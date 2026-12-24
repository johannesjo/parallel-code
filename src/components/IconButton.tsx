import { type JSX } from 'solid-js';
import { theme } from '../lib/theme';

interface IconButtonProps {
  icon: string | JSX.Element;
  onClick: JSX.EventHandler<HTMLButtonElement, MouseEvent>;
  title?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  /** Marks the button as a toggle; omit for plain actions. */
  pressed?: boolean;
  /** Set when the button opens a menu: whether that menu is open. */
  menuOpen?: boolean;
  /** -1 where the keyboard reaches the same action another way, such as a row's menu. */
  tabIndex?: number;
  ref?: (el: HTMLButtonElement) => void;
}

export function IconButton(props: IconButtonProps) {
  const isSm = () => props.size === 'sm';

  return (
    <button
      ref={props.ref}
      class="icon-btn"
      tabIndex={props.tabIndex}
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      aria-pressed={props.pressed}
      aria-haspopup={props.menuOpen === undefined ? undefined : 'menu'}
      aria-expanded={props.menuOpen}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick(e);
      }}
      style={{
        background: 'transparent',
        border: `1px solid ${theme.border}`,
        color: theme.fgMuted,
        cursor: props.disabled ? 'default' : 'pointer',
        opacity: props.disabled ? '0.5' : undefined,
        'border-radius': 'var(--radius-sm)',
        padding: isSm() ? '2px' : '4px',
        'font-size': isSm() ? '11px' : '13px',
        'line-height': '1',
        'flex-shrink': '0',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
      }}
    >
      {props.icon}
    </button>
  );
}
