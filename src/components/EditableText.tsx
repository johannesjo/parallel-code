import { createSignal, onMount, Show } from 'solid-js';
import { theme } from '../lib/theme';

export interface EditableTextHandle {
  startEdit: () => void;
}

interface EditableTextProps {
  value: string;
  onCommit: (newValue: string) => void;
  placeholder?: string;
  class?: string;
  title?: string;
  ref?: (handle: EditableTextHandle) => void;
}

export function EditableText(props: EditableTextProps) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  // Closing the editor removes the focused input, and Chromium then fires blur:
  // without this, Escape would commit the draft and Enter would commit twice.
  let done = false;

  function startEdit() {
    done = false;
    setDraft(props.value);
    setEditing(true);
  }

  onMount(() => {
    props.ref?.({ startEdit });
  });

  function commit() {
    if (done) return;
    done = true;
    const val = draft().trim();
    setEditing(false);
    if (val && val !== props.value) {
      props.onCommit(val);
    }
  }

  function cancel() {
    if (done) return;
    done = true;
    setEditing(false);
  }

  return (
    <Show
      when={editing()}
      fallback={
        <span
          class={props.class}
          title={props.title}
          onDblClick={startEdit}
          style={{
            cursor: 'default',
            'white-space': 'nowrap',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'min-width': '0',
          }}
        >
          {props.value || props.placeholder}
        </span>
      }
    >
      <input
        class={['editable-text-input', props.class].filter(Boolean).join(' ')}
        ref={(el) => requestAnimationFrame(() => el.focus())}
        value={draft()}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') cancel();
        }}
        onBlur={commit}
        style={{
          background: theme.bgInput,
          border: `1px solid ${theme.borderFocus}`,
          'border-radius': 'var(--radius-xs)',
          padding: '2px 6px',
          color: theme.fg,
          outline: 'none',
          width: '100%',
          'min-width': '0',
        }}
      />
    </Show>
  );
}
