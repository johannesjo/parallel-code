import type { JSX } from 'solid-js';

/** One on/off setting of a card or a slot. */
export function CardCheckbox(props: {
  checked: boolean;
  onChange: (on: boolean) => void;
  title?: string;
  /** Takes a line of its own among checkboxes in columns. */
  wide?: boolean;
  children: JSX.Element;
}) {
  return (
    <label
      class="card-editor-check"
      classList={{ 'card-editor-check-wide': props.wide }}
      title={props.title}
    >
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
      />
      <span>{props.children}</span>
    </label>
  );
}
