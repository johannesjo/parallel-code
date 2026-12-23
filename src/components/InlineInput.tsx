import { createSignal, onCleanup, onMount, useContext } from 'solid-js';
import { DialogsHiddenContext, isUnderAnotherDialog, useDialogHold } from '../lib/dialog-stack';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import type { DiffInteractionMode } from './review-types';
import { CommentIcon } from './icons';

interface InlineInputProps {
  onSubmit: (text: string, mode: DiffInteractionMode) => void;
  onDismiss: () => void;
}

export function InlineInput(props: InlineInputProps) {
  const [text, setText] = createSignal('');
  const [mode, setMode] = createSignal<DiffInteractionMode>('review');
  let inputRef: HTMLInputElement | undefined;
  let rootRef: HTMLDivElement | undefined;
  // Hidden with its background task's dialog: Escape belongs to the task shown,
  // and the draft waits for the user's return.
  const hidden = useContext(DialogsHiddenContext);
  useDialogHold(() => text().trim() !== '');

  onMount(() => {
    requestAnimationFrame(() => inputRef?.focus());
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || hidden()) return;
      // A dialog opened over this one's owns Escape; the draft stays.
      if (isUnderAnotherDialog(rootRef)) return;
      e.preventDefault();
      e.stopPropagation();
      props.onDismiss();
    };
    document.addEventListener('keydown', onGlobalKeyDown, true);
    onCleanup(() => document.removeEventListener('keydown', onGlobalKeyDown, true));
  });

  const borderColor = () => (mode() === 'review' ? theme.warning : theme.accent);
  const placeholder = () =>
    mode() === 'review' ? 'Add review comment...' : 'Ask about this code...';

  function submit() {
    const t = text().trim();
    if (t) props.onSubmit(t, mode());
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape') {
      props.onDismiss();
    }
  }

  return (
    <div
      ref={rootRef}
      class="diff-note"
      onMouseUp={(e) => e.stopPropagation()}
      style={{
        margin: '4px 40px 4px 80px',
        'max-width': '560px',
        display: 'flex',
        gap: '4px',
        padding: '4px',
        background: theme.bgElevated,
        border: `1px solid ${theme.border}`,
        'border-left': `3px solid ${borderColor()}`,
        'border-radius': 'var(--radius-xs)',
      }}
    >
      {/* Mode toggle */}
      <div
        style={{
          display: 'flex',
          'border-radius': 'var(--radius-xs)',
          overflow: 'hidden',
          border: `1px solid ${theme.borderSubtle}`,
          'flex-shrink': '0',
          'align-self': 'center',
        }}
      >
        <button
          classList={{ 'text-btn': mode() !== 'review' }}
          onClick={() => setMode('review')}
          style={{
            background:
              mode() === 'review' ? `var(--control-on-bg, ${theme.warning})` : 'transparent',
            color:
              mode() === 'review' ? `var(--control-on-fg, ${theme.accentText})` : theme.fgMuted,
            border: 'none',
            'font-size': sf(11),
            padding: '2px 8px',
            cursor: 'pointer',
          }}
        >
          Comment
        </button>
        <button
          classList={{ 'text-btn': mode() !== 'ask' }}
          onClick={() => setMode('ask')}
          style={{
            background: mode() === 'ask' ? `var(--control-on-bg, ${theme.accent})` : 'transparent',
            color: mode() === 'ask' ? `var(--control-on-fg, ${theme.accentText})` : theme.fgMuted,
            border: 'none',
            'font-size': sf(11),
            padding: '2px 8px',
            cursor: 'pointer',
          }}
        >
          Ask
        </button>
      </div>

      {/* Text input */}
      <input
        ref={inputRef}
        type="text"
        placeholder={placeholder()}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={handleKeyDown}
        style={{
          flex: '1',
          background: theme.bgInput,
          border: `1px solid ${theme.borderSubtle}`,
          'border-radius': 'var(--radius-xs)',
          color: theme.fg,
          'font-size': sf(13),
          'font-family': 'var(--font-ui)',
          padding: '4px 8px',
          outline: 'none',
        }}
      />

      {/* Submit button */}
      <button
        class="btn-secondary btn-with-icon"
        onClick={submit}
        disabled={!text().trim()}
        style={{
          background: text().trim() ? theme.bgInput : 'transparent',
          border: `1px solid ${text().trim() ? theme.border : theme.borderSubtle}`,
          color: text().trim() ? theme.fg : theme.fgMuted,
          cursor: text().trim() ? 'pointer' : 'default',
          padding: '4px 10px',
          'border-radius': 'var(--radius-xs)',
          'font-size': sf(12),
          'font-weight': '600',
        }}
      >
        <CommentIcon size={12} />
        {mode() === 'review' ? 'Comment' : 'Ask'}
      </button>

      {/* Cancel button */}
      <button
        class="btn-secondary"
        onClick={() => props.onDismiss()}
        title="Cancel (Esc)"
        aria-label="Cancel"
        style={{
          background: 'transparent',
          border: `1px solid ${theme.borderSubtle}`,
          color: theme.fgMuted,
          cursor: 'pointer',
          padding: '4px 8px',
          'border-radius': 'var(--radius-xs)',
          'font-size': sf(14),
          'line-height': '1',
          'align-self': 'center',
        }}
      >
        &times;
      </button>
    </div>
  );
}
