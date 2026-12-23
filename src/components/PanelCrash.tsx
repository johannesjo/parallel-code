import { Show, untrack, type JSX } from 'solid-js';
import { errMessage, error as logError } from '../lib/log';
import { isStaleBuildError } from '../lib/stale-build';
import { theme } from '../lib/theme';
import { restartApp } from '../store/updates';
import { SyncIcon } from './icons';

interface PanelCrashProps {
  err: unknown;
  title?: string;
  onRetry: () => void;
  /** Leaves the crashed part; without it there is only Retry. */
  onClose?: () => void;
  closeLabel?: string;
  /** One line, for a bar of the window. */
  row?: boolean;
  style?: JSX.CSSProperties;
}

/** The error screen of one part of the window, shown in place of its content. */
export function PanelCrash(props: PanelCrashProps) {
  // Only a restart helps then: a retry asks for the same missing file again.
  const stale = () => isStaleBuildError(props.err);
  const title = () => (stale() ? 'Parallel Code was updated' : (props.title ?? 'Panel crashed'));
  untrack(() => logError('ui.crash', title(), props.err));
  return (
    <div
      role="alert"
      style={{
        height: props.row ? undefined : '100%',
        display: 'flex',
        'flex-direction': props.row ? 'row' : 'column',
        'align-items': 'center',
        // A small pane scrolls to what does not fit, from the title on.
        'justify-content': 'safe center',
        overflow: props.row ? undefined : 'auto',
        gap: '12px',
        padding: props.row ? '4px 12px' : '24px',
        background: theme.islandBg,
        'border-radius': props.row ? undefined : 'var(--radius-lg)',
        border: `1px solid ${theme.border}`,
        color: theme.fgMuted,
        'font-size': '14px',
        ...props.style,
      }}
    >
      <div style={{ color: stale() ? theme.fg : theme.error, 'font-weight': '600' }}>{title()}</div>
      <div
        style={{
          'text-align': 'center',
          'word-break': 'break-word',
          'max-width': props.row ? undefined : '300px',
        }}
      >
        {stale()
          ? 'A newer version was installed while the app was running. Restart to load it.'
          : errMessage(props.err)}
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          class="btn-secondary btn-with-icon"
          onClick={() => (stale() ? restartApp() : props.onRetry())}
          style={{
            background: theme.controlBg,
            border: `1px solid ${theme.border}`,
            color: theme.fg,
            padding: '6px 16px',
            'border-radius': 'var(--radius-sm)',
            cursor: 'pointer',
          }}
        >
          <SyncIcon size={12} />
          {stale() ? 'Restart' : 'Retry'}
        </button>
        <Show when={props.onClose}>
          <button
            class="btn-secondary"
            onClick={() => props.onClose?.()}
            style={{
              background: theme.controlBg,
              border: `1px solid ${theme.border}`,
              color: theme.error,
              padding: '6px 16px',
              'border-radius': 'var(--radius-sm)',
              cursor: 'pointer',
            }}
          >
            {props.closeLabel ?? 'Close'}
          </button>
        </Show>
      </div>
    </div>
  );
}
