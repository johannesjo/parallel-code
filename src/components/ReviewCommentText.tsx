import { Show, batch, createSignal } from 'solid-js';
import { sf } from '../lib/fontScale';
import { theme } from '../lib/theme';

interface ReviewCommentTextProps {
  id: string;
  comment: string;
  /** The list it is shown in: the same comment shows in the diff and in the sidebar. */
  place: 'diff' | 'sidebar';
  fontSize: number;
  /** Without it the comment can only be read. */
  onUpdate?: (comment: string) => void;
}

/** Set while an edit ends from the keyboard, for the text that shows next to take the focus. */
let returningTo: string | undefined;

/** A review comment's text; a click or Enter turns it into a field. */
export function ReviewCommentText(props: ReviewCommentTextProps) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const key = () => `${props.place} ${props.id}`;
  let pressedAt = { x: 0, y: 0 };

  function startEdit(e: MouseEvent) {
    e.stopPropagation();
    // Dragging over the text, to select it, ends in a click too.
    if (e.detail > 0 && Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > 4) return;
    setDraft(props.comment);
    setEditing(true);
  }

  function endEdit(save: boolean) {
    // The field also loses the focus by being removed.
    if (!editing()) return;
    const comment = draft().trim();
    batch(() => {
      setEditing(false);
      if (save && comment && comment !== props.comment) props.onUpdate?.(comment);
    });
  }

  function endEditFromKeyboard(save: boolean) {
    // A flag, not the element: a saved comment is a new one, shown by a new element.
    returningTo = key();
    endEdit(save);
    returningTo = undefined;
  }

  const textStyle = () => ({
    color: theme.fg,
    'white-space': 'pre-wrap' as const,
    'font-size': sf(props.fontSize),
    'margin-top': '4px',
  });

  return (
    <Show
      when={!editing()}
      fallback={
        <input
          ref={(el) => requestAnimationFrame(() => el.focus())}
          type="text"
          aria-label="Comment"
          value={draft()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              endEditFromKeyboard(true);
            }
            if (e.key === 'Escape') {
              // Handled here: the viewer's dialog closes on an Escape nobody took.
              e.preventDefault();
              endEditFromKeyboard(false);
            }
          }}
          onBlur={() => endEdit(true)}
          style={{
            width: '100%',
            background: theme.bgInput,
            border: `1px solid ${theme.borderSubtle}`,
            'border-radius': 'var(--radius-xs)',
            color: theme.fg,
            'font-size': sf(props.fontSize),
            'font-family': 'var(--font-ui)',
            padding: '4px 8px',
            'margin-top': '4px',
            outline: 'none',
            'box-sizing': 'border-box',
          }}
        />
      }
    >
      <Show when={props.onUpdate} fallback={<div style={textStyle()}>{props.comment}</div>}>
        <button
          ref={(el) => {
            if (returningTo === key()) queueMicrotask(() => el.focus());
          }}
          type="button"
          aria-label={`Edit comment: ${props.comment}`}
          onMouseDown={(e) => (pressedAt = { x: e.clientX, y: e.clientY })}
          onClick={startEdit}
          style={{
            ...textStyle(),
            display: 'block',
            width: '100%',
            padding: '0',
            border: 'none',
            background: 'none',
            'font-family': 'inherit',
            'line-height': 'inherit',
            'text-align': 'left',
            // Without this a button's text cannot be selected.
            'user-select': 'text',
            cursor: 'text',
          }}
        >
          {props.comment}
        </button>
      </Show>
    </Show>
  );
}
