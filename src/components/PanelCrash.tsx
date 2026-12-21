import { theme } from '../lib/theme';
import { SyncIcon } from './icons';

interface PanelCrashProps {
  title?: string;
  message: string;
  retryLabel?: string;
  onRetry: () => void;
  closeLabel: string;
  onClose: () => void;
}

/** The error screen of one column of the tiling layout, shown in place of its content. */
export function PanelCrash(props: PanelCrashProps) {
  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        'flex-direction': 'column',
        'align-items': 'center',
        'justify-content': 'center',
        gap: '12px',
        padding: '24px',
        background: theme.islandBg,
        'border-radius': 'var(--radius-lg)',
        border: `1px solid ${theme.border}`,
        color: theme.fgMuted,
        'font-size': '14px',
      }}
    >
      <div style={{ color: theme.error, 'font-weight': '600' }}>
        {props.title ?? 'Panel crashed'}
      </div>
      <div
        style={{
          'text-align': 'center',
          'word-break': 'break-word',
          'max-width': '300px',
        }}
      >
        {props.message}
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          class="btn-secondary btn-with-icon"
          onClick={() => props.onRetry()}
          style={{
            background: theme.bgElevated,
            border: `1px solid ${theme.border}`,
            color: theme.fg,
            padding: '6px 16px',
            'border-radius': 'var(--radius-sm)',
            cursor: 'pointer',
          }}
        >
          <SyncIcon size={12} />
          {props.retryLabel ?? 'Retry'}
        </button>
        <button
          class="btn-secondary"
          onClick={() => props.onClose()}
          style={{
            background: theme.bgElevated,
            border: `1px solid ${theme.border}`,
            color: theme.error,
            padding: '6px 16px',
            'border-radius': 'var(--radius-sm)',
            cursor: 'pointer',
          }}
        >
          {props.closeLabel}
        </button>
      </div>
    </div>
  );
}
