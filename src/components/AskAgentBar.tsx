import { createSignal } from 'solid-js';
import { theme, sectionLabelStyle } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { IconButton } from './IconButton';
import { CloseIcon, CommentIcon } from './icons';

export interface AskAgentBarProps {
  /** Accessible name of the form. */
  label: string;
  /** Accessible name of the instruction field. */
  inputLabel: string;
  placeholder: string;
  /** The passage the question is about. */
  quote: string;
  /** The typed instruction; held by the caller so it outlives this bar. */
  instruction: string;
  onInstruction: (text: string) => void;
  /** Drops the attached passage (the × button, and Escape in the field). */
  onDismiss: () => void;
  /** False while the agent cannot take a prompt (asking a question, gone). */
  canSend: boolean;
  /** Resolves true once the instruction was handed over; the field is then cleared. */
  onSend: (instruction: string) => Promise<boolean>;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The task canvas's ask form: a question attached to a passage. */
export function AskAgentBar(props: AskAgentBarProps) {
  const [sending, setSending] = createSignal(false);

  async function send(e: Event) {
    e.preventDefault();
    if (sending() || !props.canSend) return;
    setSending(true);
    try {
      if (await props.onSend(props.instruction)) props.onInstruction('');
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      aria-label={props.label}
      onSubmit={(e) => void send(e)}
      style={{
        'flex-shrink': '0',
        display: 'flex',
        'flex-direction': 'column',
        gap: '6px',
        padding: '6px 8px 8px',
        'border-top': `1px solid ${theme.border}`,
        background: theme.bgElevated,
      }}
    >
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          gap: '6px',
        }}
      >
        <span
          style={{
            ...sectionLabelStyle,
            'font-size': sf(10),
            color: theme.fgMuted,
            'flex-shrink': '0',
          }}
        >
          Ask about
        </span>
        <span
          title={props.quote}
          style={{
            flex: '1',
            'min-width': '0',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'white-space': 'nowrap',
            color: theme.fgMuted,
            'font-size': sf(11),
            'font-family': 'var(--font-ui)',
            'font-style': 'italic',
          }}
        >
          {`“${oneLine(props.quote)}”`}
        </span>
        <IconButton
          icon={<CloseIcon size={10} />}
          onClick={props.onDismiss}
          title="Dismiss"
          size="sm"
        />
      </div>
      <div style={{ display: 'flex', gap: '6px' }}>
        <input
          aria-label={props.inputLabel}
          placeholder={props.placeholder}
          value={props.instruction}
          disabled={sending()}
          onInput={(e) => props.onInstruction(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.isComposing) props.onDismiss();
          }}
          style={{
            flex: '1',
            'min-width': '0',
            background: theme.bgInput,
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-sm)',
            padding: '5px 8px',
            color: theme.fg,
            'font-size': sf(12),
            'font-family': 'var(--font-ui)',
          }}
        />
        <button
          type="submit"
          class="btn-secondary btn-with-icon"
          disabled={!props.canSend || sending()}
          title={
            props.canSend
              ? 'Send the passage and your question to the agent'
              : 'The agent cannot take a prompt now'
          }
          style={{
            padding: '5px 12px',
            'font-size': sf(12),
            'font-family': 'var(--font-ui)',
            'font-weight': '500',
            background: theme.bgInput,
            color: theme.fg,
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-sm)',
            cursor: props.canSend ? 'pointer' : 'default',
            opacity: props.canSend ? '1' : '0.5',
            'white-space': 'nowrap',
          }}
        >
          <CommentIcon size={12} />
          Ask agent
        </button>
      </div>
    </form>
  );
}
