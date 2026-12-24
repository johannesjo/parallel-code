import { For, Show, createSignal, createUniqueId, onMount } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { sf } from '../lib/fontScale';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { theme } from '../lib/theme';
import { Dialog } from './Dialog';
import { CloseIcon, SyncIcon } from './icons';

interface MCPLogEntry {
  level: 'info' | 'error';
  msg: string;
  ts: number;
}

/** What the app's MCP server logged lately; offered while verbose logging is on. */
export function MCPLogDialog(props: { onClose: () => void }) {
  const [logs, setLogs] = createSignal<MCPLogEntry[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal('');
  const titleId = createUniqueId();

  // A failed read must end the loading state, or the modal says Loading… for good.
  function loadLogs(): void {
    setLoading(true);
    setLoadError('');
    invoke<MCPLogEntry[]>(IPC.GetMCPLogs)
      .then(setLogs)
      .catch((err: unknown) => setLoadError(errMessage(err)))
      .finally(() => setLoading(false));
  }

  onMount(loadLogs);

  return (
    <Dialog
      open={true}
      onClose={props.onClose}
      width="680px"
      labelledBy={titleId}
      panelStyle={{
        background: theme.bgElevated,
        'border-radius': 'var(--radius-md)',
        padding: '16px',
        'max-height': '60vh',
        gap: '8px',
      }}
    >
      <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center' }}>
        <span id={titleId} style={{ 'font-size': sf(12), 'font-weight': '600', color: theme.fg }}>
          MCP logs
        </span>
        <button
          class="icon-btn"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: theme.fgSubtle,
            'font-size': sf(14),
          }}
          onClick={() => props.onClose()}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <div
        style={{
          'overflow-y': 'auto',
          'font-family': "'JetBrains Mono', monospace",
          'font-size': sf(11),
          background: theme.bgInput,
          'border-radius': 'var(--radius-xs)',
          padding: '8px',
          flex: '1',
          'min-height': '0',
        }}
      >
        <Show when={!loading()} fallback={<span style={{ color: theme.fgSubtle }}>Loading…</span>}>
          <Show when={loadError()}>
            <div role="alert" style={{ color: theme.error, 'margin-bottom': '6px' }}>
              Could not load MCP logs: {loadError()}
            </div>
          </Show>
          <Show
            when={logs().length > 0 || loadError()}
            fallback={<span style={{ color: theme.fgSubtle }}>No MCP log entries yet.</span>}
          >
            <For each={logs()}>
              {(entry) => (
                <div
                  style={{
                    color: entry.level === 'error' ? theme.error : theme.fgMuted,
                    'margin-bottom': '2px',
                  }}
                >
                  <span style={{ color: theme.fgSubtle }}>
                    {new Date(entry.ts).toLocaleTimeString()}{' '}
                  </span>
                  <span style={{ color: entry.level === 'error' ? theme.error : theme.fg }}>
                    [{entry.level}]{' '}
                  </span>
                  {entry.msg}
                </div>
              )}
            </For>
          </Show>
        </Show>
      </div>
      <div style={{ 'font-size': sf(11), color: theme.fgSubtle }}>
        Showing last 200 entries. Refresh to reload.
        <button
          class="btn-with-icon"
          style={{
            'margin-left': '8px',
            background: 'none',
            border: `1px solid ${theme.border}`,
            cursor: 'pointer',
            color: theme.fgMuted,
            'font-size': sf(11),
            'border-radius': 'var(--radius-xs)',
            padding: '1px 6px',
          }}
          onClick={loadLogs}
        >
          <SyncIcon size={12} />
          Refresh
        </button>
      </div>
    </Dialog>
  );
}
