import { For, Show, createSignal, type JSX } from 'solid-js';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { CheckIcon, ChevronDownIcon } from './icons';
import { PopupMenu } from './PopupMenu';

const MENU_WIDTH = 190;

interface ModelMenuChoice {
  value: string;
  label: string;
  title?: string;
  /** Why the choice cannot be picked now; the row shows it greyed out. */
  disabledReason?: string;
}
interface ModelMenuGroup {
  heading: string;
  choices: ModelMenuChoice[];
  empty?: string;
}
/** A second, independent choice under the models, such as the reasoning level. */
interface ModelMenuSection {
  heading: string;
  choices: ModelMenuChoice[];
  value: string;
  onSelect: (value: string) => void;
}
interface ModelMenuProps {
  label: string;
  /** Visible trigger text; without it the trigger is a bare chevron. */
  text?: string;
  title?: string;
  groups: ModelMenuGroup[];
  value: string;
  onSelect: (value: string) => void;
  onOpen?: () => void;
  section?: ModelMenuSection;
  disabled?: boolean;
  /** Opens the menu as wide as the trigger, as a select's picker is. */
  matchTriggerWidth?: boolean;
  style?: JSX.CSSProperties;
  class?: string;
}

/** One set of choices; a group per set keeps screen readers to one checked row each. */
function MenuGroup(props: { heading: string; children: JSX.Element }) {
  return (
    <div
      role="group"
      aria-label={props.heading}
      style={{ display: 'flex', 'flex-direction': 'column', gap: '1px' }}
    >
      <div
        aria-hidden="true"
        style={{
          padding: '6px 8px 2px',
          'font-size': sf(10),
          'text-transform': 'var(--label-case, uppercase)',
          'letter-spacing': 'var(--label-tracking, 0.06em)',
          color: theme.fgMuted,
        }}
      >
        {props.heading}
      </div>
      {props.children}
    </div>
  );
}

function MenuRow(props: { choice: ModelMenuChoice; checked: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      class="menu-row"
      aria-checked={props.checked}
      disabled={!!props.choice.disabledReason}
      title={props.choice.title}
      onClick={(e) => {
        e.stopPropagation();
        props.onPick();
      }}
      style={{
        display: 'flex',
        'align-items': 'center',
        gap: '6px',
        padding: '5px 8px',
        background: 'transparent',
        border: 'none',
        'border-radius': 'var(--radius-sm)',
        color: props.choice.disabledReason ? theme.fgMuted : theme.fg,
        cursor: props.choice.disabledReason ? 'default' : 'pointer',
        'text-align': 'left',
        font: 'inherit',
        'font-size': sf(12),
      }}
    >
      {/* The space is reserved on every row, so the labels line up. */}
      <span
        aria-hidden="true"
        style={{
          width: '12px',
          'flex-shrink': '0',
          color: theme.success,
          display: 'inline-flex',
        }}
      >
        <Show when={props.checked}>
          <CheckIcon size={12} />
        </Show>
      </span>
      <span style={{ display: 'flex', 'flex-direction': 'column' }}>
        {props.choice.label}
        <Show when={props.choice.disabledReason}>
          {(reason) => (
            <span style={{ 'font-size': sf(11), color: theme.fgSubtle }}>{reason()}</span>
          )}
        </Show>
      </span>
    </button>
  );
}

function ModelList(props: ModelMenuProps & { anchor?: HTMLElement; onClose: () => void }) {
  const width = () =>
    Math.max(MENU_WIDTH, props.matchTriggerWidth ? (props.anchor?.offsetWidth ?? 0) : 0);
  return (
    <PopupMenu
      label={props.label}
      anchor={props.anchor}
      width={width()}
      layer="var(--z-overlay)"
      onClose={props.onClose}
      style={{
        width: `${width()}px`,
        'border-radius': 'var(--radius-md)',
        padding: '4px',
        display: 'flex',
        'flex-direction': 'column',
        gap: '1px',
      }}
    >
      <For each={props.groups}>
        {(group) => (
          <MenuGroup heading={group.heading}>
            <Show when={group.empty && group.choices.length === 0}>
              <div
                role="presentation"
                style={{
                  padding: '5px 8px 5px 26px',
                  'font-size': sf(12),
                  color: theme.fgSubtle,
                }}
              >
                {group.empty}
              </div>
            </Show>
            <For each={group.choices}>
              {(choice) => (
                <MenuRow
                  choice={choice}
                  checked={props.value === choice.value}
                  onPick={() => {
                    props.onSelect(choice.value);
                    props.onClose();
                  }}
                />
              )}
            </For>
          </MenuGroup>
        )}
      </For>
      <Show when={props.section}>
        {(section) => (
          <MenuGroup heading={section().heading}>
            <For each={section().choices}>
              {(choice) => (
                <MenuRow
                  choice={choice}
                  checked={section().value === choice.value}
                  onPick={() => {
                    section().onSelect(choice.value);
                    props.onClose();
                  }}
                />
              )}
            </For>
          </MenuGroup>
        )}
      </Show>
    </PopupMenu>
  );
}

export function ModelMenu(props: ModelMenuProps) {
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        // The name includes the visible text, so speech input can target it.
        aria-label={props.text ? `${props.label}: ${props.text}` : props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        title={props.title ?? props.label}
        disabled={props.disabled}
        class={props.class}
        style={props.style}
        onClick={(event) => {
          // The notes overlay behind the button reacts to clicks of its own.
          event.stopPropagation();
          // Load choices only when the user opens the menu.
          if (!open()) props.onOpen?.();
          setOpen(!open());
        }}
      >
        <Show when={props.text}>
          <span>{props.text}</span>
        </Show>
        <ChevronDownIcon size={12} />
      </button>
      <Show when={open()}>
        <ModelList {...props} anchor={trigger} onClose={() => setOpen(false)} />
      </Show>
    </>
  );
}
