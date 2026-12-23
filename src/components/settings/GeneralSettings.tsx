import { createSignal, Match, onCleanup, onMount, Show, Switch, untrack } from 'solid-js';
import { theme } from '../../lib/theme';
import {
  store,
  setAutoTrustFolders,
  setDesktopNotificationsEnabled,
  saveState,
  setEditorCommand,
  setKeepCommitTimes,
  setResumeAgentsOnLaunch,
  setVerboseLogging,
  updateStatus,
  checkForUpdates,
} from '../../store/store';
import { setFeatureHintsEnabled } from '../../store/onboarding';
import { SuperProductivitySettings } from '../SuperProductivitySettings';
import { SyncIcon } from '../icons';
import {
  KEEP_AWAKE_LABEL,
  keepAwakeEnabled,
  keepAwakeLoaded,
  loadKeepAwake,
  setKeepAwake,
} from '../../lib/keep-awake';
import { invoke } from '../../lib/ipc';
import { IPC } from '../../../electron/ipc/channels';
import type { TaskCpuLimitStatus } from '../../ipc/types';
import { errMessage, warn } from '../../lib/log';
import { osPlatform } from '../../lib/platform';
import { buildIssueUrl, describeRuntime, type IssueKind } from '../../lib/issue-report';
import {
  SettingsCard,
  SettingsCheckboxRow,
  SettingsSection,
  settingsFieldStyle,
} from './settings-ui';

function KeepCommitTimesSetting() {
  const [unsupported, setUnsupported] = createSignal<string | null>(null);
  onMount(() => {
    invoke<string | null>(IPC.CheckKeepCommitTimes).then(setUnsupported, (err: unknown) =>
      warn('settings', 'Could not check whether git can keep commit times', { err }),
    );
  });

  return (
    <SettingsCheckboxRow
      label="Keep original commit times when merging"
      checked={store.keepCommitTimes}
      disabled={unsupported() !== null && !store.keepCommitTimes}
      onChange={(checked) => {
        setKeepCommitTimes(checked);
        // Merges read the saved setting, and autosave can take seconds.
        void saveState();
      }}
      description={
        <>
          Merging a task, or updating it from its base, keeps each commit's own time instead of
          replacing it with the time of the merge. History is then not strictly in order of
          committer date, so filters such as git log --since can miss commits
          <Show when={unsupported()}>
            {(reason) => <span style={{ display: 'block', color: theme.fg }}>{reason()}</span>}
          </Show>
        </>
      }
    />
  );
}

function TaskCpuLimitSettings() {
  const [applied, setApplied] = createSignal<TaskCpuLimitStatus>();
  const [enabled, setEnabled] = createSignal(false);
  const [percent, setPercent] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal('');
  const disabled = () => !applied() || saving();
  const changed = () =>
    enabled() !== applied()?.enabled || Number(percent()) !== applied()?.percent;
  const canApply = () => !disabled() && (changed() || (!enabled() && Boolean(applied()?.error)));

  function showStatus(status: TaskCpuLimitStatus) {
    setApplied(status);
    setEnabled(status.enabled);
    setPercent(String(status.percent));
    setError(status.error ?? '');
  }

  onMount(() => {
    const unsubscribe = window.electron.ipcRenderer.on(IPC.TaskCpuLimitFailed, (status) =>
      showStatus(status as TaskCpuLimitStatus),
    );
    onCleanup(unsubscribe);

    void invoke<TaskCpuLimitStatus>(IPC.GetTaskCpuLimit).then(
      (status) => {
        if (!untrack(applied)) showStatus(status);
      },
      (err: unknown) => {
        if (!untrack(applied)) setError(`Could not read the CPU limit. ${errMessage(err)}`);
      },
    );
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const previous = applied();
    if (!previous || !canApply()) return;
    const target = Number(percent());
    if (!Number.isInteger(target) || target < 1 || target > 100) return;

    setSaving(true);
    setError('');
    try {
      const status = await invoke<TaskCpuLimitStatus>(IPC.SetTaskCpuLimit, {
        enabled: enabled(),
        percent: target,
      });
      // A failure notification can arrive before an earlier save response.
      if (applied() === previous) showStatus(status);
    } catch (err) {
      if (applied() === previous) {
        showStatus(previous);
        setError(`Could not save the CPU limit. ${errMessage(err)}`);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title="Performance">
      <SettingsCard>
        <form
          aria-label="Task CPU limit"
          onSubmit={(event) => void save(event)}
          aria-busy={saving()}
        >
          <SettingsCheckboxRow
            label="Limit task CPU usage"
            keywords="processor"
            checked={enabled()}
            disabled={disabled()}
            onChange={setEnabled}
            description={
              'All tasks together get at most this share of the computer’s CPU. Docker tasks are not limited.' +
              (osPlatform === 'darwin'
                ? ' On a Mac the limit is approximate, and it turns itself off when macOS does not let the app slow down one of the programs. A background program the app did not notice in time may use more.'
                : ' A background program that an agent left running before you turned this on may still use more.')
            }
          />
          <div
            style={{ display: 'flex', 'align-items': 'center', 'flex-wrap': 'wrap', gap: '10px' }}
          >
            <label
              data-setting="CPU target (%)"
              style={{ display: 'flex', 'align-items': 'center', gap: '10px', 'font-size': '14px' }}
            >
              CPU target (%)
              <input
                type="number"
                min="1"
                max="100"
                step="1"
                required
                disabled={disabled()}
                value={percent()}
                onInput={(event) => setPercent(event.currentTarget.value)}
                style={{ ...settingsFieldStyle, width: '76px', 'font-size': '14px' }}
              />
            </label>
            <button
              type="submit"
              class="btn-secondary"
              disabled={!canApply()}
              style={{
                ...settingsFieldStyle,
                background: 'transparent',
                'min-width': '82px',
                'font-size': '13px',
                cursor: canApply() ? 'pointer' : 'default',
                opacity: canApply() ? '1' : '0.6',
              }}
            >
              {saving() ? 'Applying…' : 'Apply'}
            </button>
          </div>
          <div
            role="alert"
            style={{ 'font-size': '12px', color: theme.error, 'min-height': '1lh' }}
          >
            {error()}
          </div>
        </form>
      </SettingsCard>
    </SettingsSection>
  );
}

export function GeneralSettings() {
  onMount(() => void loadKeepAwake());
  // Styles shared across the Updates and Feedback sections' rows, buttons and messages.
  const updateRowStyle = {
    display: 'flex',
    'align-items': 'center',
    'justify-content': 'space-between',
    gap: '12px',
  };
  const updateSecondaryButtonStyle = (disabled: boolean) => ({
    padding: '6px 12px',
    'border-radius': 'var(--radius-sm)',
    border: `1px solid ${theme.border}`,
    background: theme.bgElevated,
    color: theme.fg,
    'font-size': '13px',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? '0.6' : '1',
  });
  const updateMessageStyle = (color: string) => ({ 'font-size': '12px', color });

  const openIssue = (kind: IssueKind) => {
    const url = buildIssueUrl(kind, {
      version: updateStatus().currentVersion,
      runtime: describeRuntime(navigator.userAgent),
      agents: store.availableAgents.filter((a) => a.available !== false).map((a) => a.name),
    });
    void invoke(IPC.ShellOpenExternal, { url });
  };

  // Phases that permit a manual check. An allow-list keeps a future phase
  // from defaulting to "shown" the way excluding non-checkable phases would.
  const canCheckForUpdates = () =>
    ['idle', 'checking', 'up-to-date', 'available', 'error'].includes(updateStatus().phase);
  return (
    <>
      <SettingsSection title="Behavior">
        <SettingsCheckboxRow
          label="Auto-trust folders"
          checked={store.autoTrustFolders}
          onChange={setAutoTrustFolders}
          description="Automatically accept trust and permission dialogs from agents"
        />
        <SettingsCheckboxRow
          label="Desktop notifications"
          keywords="alerts"
          checked={store.desktopNotificationsEnabled}
          onChange={setDesktopNotificationsEnabled}
          description="Show native notifications when tasks finish or need attention"
        />
        <SettingsCheckboxRow
          label="Resume agents on launch"
          keywords="startup"
          checked={store.resumeAgentsOnLaunch}
          onChange={setResumeAgentsOnLaunch}
          description="Start the agent of every open task when the app opens. When off, they wait, suspended, until you click Resume. The task you last had open and coordinator tasks with their sub-tasks still start"
        />
        <KeepCommitTimesSetting />
        <SettingsCheckboxRow
          label="Show feature tips"
          keywords="hints"
          checked={store.featureHintsEnabled}
          onChange={setFeatureHintsEnabled}
          description="One-time tips when a feature first becomes useful, such as change tours. Turning this on shows every tip again"
        />
        <SettingsCheckboxRow
          label={KEEP_AWAKE_LABEL}
          checked={keepAwakeEnabled()}
          disabled={!keepAwakeLoaded()}
          onChange={(checked) => void setKeepAwake(checked)}
          description="Stops the computer from sleeping so agents keep running and a paired phone can reach it. Closing a laptop lid may still put it to sleep"
        />
      </SettingsSection>
      <Show
        when={window.electron?.ipcRenderer && (osPlatform === 'darwin' || osPlatform === 'linux')}
      >
        <TaskCpuLimitSettings />
      </Show>
      <SettingsSection title="Editor">
        <SettingsCard setting="Editor command" keywords="ide vs code cursor zed">
          <label
            style={{
              display: 'flex',
              'align-items': 'center',
              gap: '10px',
            }}
          >
            <span style={{ 'font-size': '14px', color: theme.fg, 'white-space': 'nowrap' }}>
              Editor command
            </span>
            <input
              type="text"
              value={store.editorCommand}
              onInput={(e) => setEditorCommand(e.currentTarget.value)}
              placeholder="e.g. code, cursor, zed, subl"
              style={{
                flex: '1',
                ...settingsFieldStyle,
                'font-size': '14px',
                'font-family': "'JetBrains Mono', monospace",
              }}
            />
          </label>
          <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
            The command that starts your editor. Click a task’s branch name to open its folder
            there; without a command, the folder opens in the file manager.
          </span>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Super Productivity">
        <SuperProductivitySettings />
      </SettingsSection>
      <SettingsSection title="Feedback">
        <SettingsCard gap="10px" setting="Feedback" keywords="problem idea">
          <div style={{ ...updateRowStyle, 'flex-wrap': 'wrap' }}>
            <span
              style={{ ...updateMessageStyle(theme.fgSubtle), flex: '1', 'min-width': '200px' }}
            >
              Opens a GitHub issue with the app version, OS and detected agents filled in. Nothing
              is sent until you submit it.
            </span>
            <div style={{ display: 'flex', gap: '8px', 'flex-shrink': '0' }}>
              <button
                type="button"
                onClick={() => openIssue('bug')}
                style={updateSecondaryButtonStyle(false)}
              >
                Report a bug
              </button>
              <button
                type="button"
                onClick={() => openIssue('feature')}
                style={updateSecondaryButtonStyle(false)}
              >
                Suggest a feature
              </button>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Diagnostics">
        <SettingsCheckboxRow
          label="Verbose logging"
          keywords="debug"
          checked={store.verboseLogging}
          onChange={setVerboseLogging}
          description="Writes detailed messages to the developer console, to help find the cause of a problem. They can contain file paths, branch names and commit messages, so read them before you share them."
        />
      </SettingsSection>
      <SettingsSection title="Updates">
        <SettingsCard gap="10px" setting="Updates" keywords="upgrade release">
          <div style={updateRowStyle}>
            <span style={{ 'font-size': '14px', color: theme.fg }}>
              Current version
              <Show when={updateStatus().currentVersion}>
                {' '}
                <span style={{ color: theme.fgMuted }}>v{updateStatus().currentVersion}</span>
              </Show>
            </span>
            <Show when={canCheckForUpdates()}>
              <button
                type="button"
                class="btn-with-icon"
                disabled={updateStatus().phase === 'checking'}
                onClick={() => void checkForUpdates()}
                style={updateSecondaryButtonStyle(updateStatus().phase === 'checking')}
              >
                <SyncIcon size={14} />
                {updateStatus().phase === 'checking' ? 'Checking…' : 'Check for updates'}
              </button>
            </Show>
          </div>

          <Switch>
            <Match when={updateStatus().phase === 'unsupported'}>
              <span style={updateMessageStyle(theme.fgSubtle)}>
                Automatic updates are not available for this build. Download the latest release from
                GitHub to update.
              </span>
            </Match>

            <Match when={updateStatus().phase === 'up-to-date'}>
              <span style={updateMessageStyle(theme.fgSubtle)}>You are on the latest version.</span>
            </Match>

            <Match when={updateStatus().phase === 'available'}>
              <span style={updateMessageStyle(theme.fg)}>
                Version {updateStatus().latestVersion} is available. Use the update button in the
                sidebar to install.
              </span>
            </Match>

            <Match when={updateStatus().phase === 'downloading'}>
              <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
                <span style={updateMessageStyle(theme.fgSubtle)}>
                  Downloading update… {updateStatus().downloadPercent}%
                </span>
                <div
                  style={{
                    height: '6px',
                    'border-radius': 'var(--radius-xs)',
                    background: theme.bgElevated,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      // scaleX, not width: progress events arrive often and a width
                      // transition relayouts on every frame.
                      transform: `scaleX(${updateStatus().downloadPercent / 100})`,
                      'transform-origin': 'left',
                      background: theme.accent,
                      transition: 'transform var(--motion-enter) var(--ease-out)',
                    }}
                  />
                </div>
              </div>
            </Match>

            <Match when={updateStatus().phase === 'downloaded'}>
              <span style={updateMessageStyle(theme.fg)}>
                Version {updateStatus().latestVersion} is downloaded. Use the update button in the
                sidebar to restart &amp; install.
              </span>
            </Match>

            <Match when={updateStatus().phase === 'error'}>
              <span style={updateMessageStyle(theme.error)}>
                Update check failed: {updateStatus().error}
              </span>
            </Match>
          </Switch>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
