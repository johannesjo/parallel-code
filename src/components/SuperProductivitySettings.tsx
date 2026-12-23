import { createSignal, onMount, Show } from 'solid-js';
import {
  connectSuperProductivity,
  disconnectSuperProductivity,
  refreshSpConnection,
  setSpMinFocusMs,
  spConnection,
  store,
} from '../store/store';
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  settingsFieldStyle,
} from './settings/settings-ui';
import { SpGroupingSettings } from './SpGroupingSettings';
import { theme } from '../lib/theme';
import { errMessage } from '../lib/log';
import {
  SP_FOCUS_SETTLE_MS,
  SP_MIN_FOCUS_CHOICES_MS,
  type SpConnectionState,
} from '../../electron/shared/super-productivity';
import { CloseIcon, PlugIcon, SyncIcon } from './icons';

/** IPC errors arrive as "Error invoking remote method '…': Error: <message>". */
function readableError(err: unknown): string {
  return errMessage(err)
    .replace(/^Error invoking remote method '[^']*': /, '')
    .replace(/^Error: /, '');
}

const STATUS_TEXT: Record<SpConnectionState, string> = {
  not_configured: 'Not connected',
  connected: 'Connected',
  // Super Productivity stops listening when its API is off, so a never-enabled
  // API looks exactly like the app not running.
  unreachable: 'Not reachable — is Super Productivity running, with its Local REST API turned on?',
  disabled: 'The Local REST API is turned off in Super Productivity',
  unauthorized: 'Super Productivity rejected the token — paste the current one',
  not_ready: 'Super Productivity is still starting',
};

function minFocusLabel(ms: number): string {
  if (ms === SP_FOCUS_SETTLE_MS) return '1.5 seconds (default)';
  if (ms < 60_000) return `${ms / 1000} seconds`;
  const minutes = ms / 60_000;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

const MIN_FOCUS_OPTIONS = SP_MIN_FOCUS_CHOICES_MS.map((ms) => ({
  value: String(ms),
  label: minFocusLabel(ms),
}));

/**
 * Connection to Super Productivity's Local REST API. The token is handed to
 * the main process and never read back.
 */
export function SuperProductivitySettings() {
  const [token, setToken] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  onMount(() => void refreshSpConnection());

  async function run(action: () => Promise<unknown>): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(readableError(err));
    } finally {
      setBusy(false);
    }
  }

  function connect(e: Event) {
    e.preventDefault();
    const value = token().trim();
    if (!value) return;
    void run(async () => {
      await connectSuperProductivity(value);
      setToken('');
    });
  }

  const statusColor = () => {
    const state = spConnection();
    if (state === 'connected') return theme.success;
    return state === 'not_configured' ? theme.fgMuted : theme.warning;
  };
  // Asking for a token only makes sense when there is none or it was rejected;
  // for the other states the token is not the problem.
  const needsToken = () => {
    const state = spConnection();
    return state === 'not_configured' || state === 'unauthorized';
  };

  return (
    <SettingsSection
      title="Super Productivity"
      description="Tracks your time on the task you focus here, keeps task titles in sync and marks tasks done when you merge or close them. Creates missing tasks in Super Productivity when needed."
    >
      <SettingsGroup>
        <SettingsRow
          label="Connection"
          error={error()}
          description={
            <span role="status" style={{ color: statusColor() }}>
              {busy() ? 'Checking…' : STATUS_TEXT[spConnection()]}
            </span>
          }
        >
          <Show when={spConnection() !== 'not_configured'}>
            <div class="settings-controls">
              <SettingsButton disabled={busy()} onClick={() => void run(refreshSpConnection)}>
                <SyncIcon size={14} />
                Check again
              </SettingsButton>
              <SettingsButton
                disabled={busy()}
                onClick={() => void run(disconnectSuperProductivity)}
              >
                <CloseIcon size={14} />
                Disconnect
              </SettingsButton>
            </div>
          </Show>
        </SettingsRow>
        <Show when={needsToken()}>
          <SettingsRow
            label="Access token"
            description={
              <>
                In Super Productivity, turn on <strong>Settings → Misc → Local REST API</strong> and
                copy its access token.
              </>
            }
          >
            <form class="settings-controls" onSubmit={connect}>
              <input
                type="password"
                class="settings-text"
                autocomplete="off"
                spellcheck={false}
                placeholder="Access token"
                aria-label="Super Productivity access token"
                value={token()}
                onInput={(e) => {
                  setToken(e.currentTarget.value);
                  setError(null);
                }}
                style={settingsFieldStyle}
              />
              <SettingsButton type="submit" disabled={busy() || !token().trim()}>
                <PlugIcon size={14} />
                {spConnection() === 'not_configured' ? 'Connect' : 'Replace token'}
              </SettingsButton>
            </form>
          </SettingsRow>
        </Show>
        <Show when={spConnection() !== 'not_configured'}>
          <SettingsSelect
            label="Minimum focus time"
            value={String(store.superProductivityMinFocusMs)}
            options={MIN_FOCUS_OPTIONS}
            onChange={(ms) => setSpMinFocusMs(Number(ms))}
            description="How long you focus a task here, added up across visits, before Super Productivity adds and tracks it. Until then it keeps tracking what it tracked before."
          />
          <SpGroupingSettings />
        </Show>
      </SettingsGroup>
    </SettingsSection>
  );
}
