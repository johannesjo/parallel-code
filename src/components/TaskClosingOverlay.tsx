import { Show, type JSX } from 'solid-js';
import { theme } from '../lib/theme';
import { retryCloseTask } from '../store/store';
import { hasOwnWorktree, KEEP_WORKTREE_TITLE } from '../store/task-removal';
import type { Task } from '../store/types';
import { SyncIcon } from './icons';

function OverlayButton(props: { title?: string; onClick: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class="btn-with-icon"
      title={props.title}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
      style={{
        background: theme.controlBg,
        border: `1px solid ${theme.border}`,
        color: theme.fg,
        padding: '6px 16px',
        'border-radius': 'var(--radius-sm)',
        cursor: 'pointer',
        'font-size': '13px',
      }}
    >
      {props.children}
    </button>
  );
}

export function TaskClosingOverlay(props: { task: Task }) {
  return (
    <Show when={props.task.closingStatus && props.task.closingStatus !== 'removing'}>
      <div
        style={{
          position: 'absolute',
          inset: '0',
          'z-index': '50',
          background: 'var(--scrim, rgba(0, 0, 0, 0.6))',
          display: 'flex',
          'flex-direction': 'column',
          'align-items': 'center',
          'justify-content': 'center',
          gap: '12px',
          'border-radius': 'var(--radius-lg)',
          color: theme.fg,
        }}
      >
        <Show when={props.task.closingStatus === 'closing'}>
          <div style={{ 'font-size': '14px', color: theme.fgMuted }}>Closing task...</div>
        </Show>
        <Show when={props.task.closingStatus === 'error'}>
          <div style={{ 'font-size': '14px', color: theme.error, 'font-weight': '600' }}>
            Close failed
          </div>
          <div
            style={{
              'font-size': '12px',
              color: theme.fgMuted,
              'max-width': 'min(420px, 90%)',
              'text-align': 'center',
              'word-break': 'break-word',
            }}
          >
            {props.task.closingError}
          </div>
          <div
            style={{
              display: 'flex',
              'flex-wrap': 'wrap',
              'justify-content': 'center',
              gap: '8px',
            }}
          >
            <OverlayButton onClick={() => void retryCloseTask(props.task.id)}>
              <SyncIcon size={14} />
              Retry
            </OverlayButton>
            <Show when={hasOwnWorktree(props.task)}>
              <OverlayButton
                title={KEEP_WORKTREE_TITLE}
                onClick={() => void retryCloseTask(props.task.id, { keepWorktree: true })}
              >
                Remove from app
              </OverlayButton>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
