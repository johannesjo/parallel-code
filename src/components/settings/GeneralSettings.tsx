import { createSignal, Match, onCleanup, onMount, Show, Switch, untrack } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import type { TaskCpuLimitStatus } from '../../ipc/types';
import { buildIssueUrl, describeRuntime, type IssueKind } from '../../lib/issue-report';
import { invoke } from '../../lib/ipc';
import {
  KEEP_AWAKE_LABEL,
  keepAwakeEnabled,
  keepAwakeLoaded,
  loadKeepAwake,
  setKeepAwake,
} from '../../lib/keep-awake';
import { errMessage } from '../../lib/log';
import { osPlatform } from '../../lib/platform';
import { setFeatureHintsEnabled } from '../../store/onboarding';
import {
  checkForUpdates,
  setDesktopNotificationsEnabled,
  setResumeAgentsOnLaunch,
  setVerboseLogging,
  store,
  toggleHelpDialog,
  toggleSettingsDialog,
  updateStatus,
} from '../../store/store';
import { SyncIcon } from '../icons';
import {
  SettingsButton,
  SettingsCheckboxRow,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  settingsFieldStyle,
} from './settings-ui';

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
    <form
      class="settings-rows"
      aria-label="Task CPU limit"
      onSubmit={(event) => void save(event)}
      aria-busy={saving()}
    >
      <SettingsCheckboxRow
        label="Limit task CPU usage"
        checked={enabled()}
        disabled={disabled()}
        onChange={setEnabled}
        description={
          'All native tasks share this percentage of the computer’s total CPU capacity.' +
          (osPlatform === 'darwin'
            ? ' The macOS target is approximate. Throttling turns off if a protected process prevents it from meeting the target. A process that detaches before the app detects it may run uncapped.'
            : ' A process that fully detached before you enabled the limit may still run uncapped.')
        }
      />
      <SettingsRow
        label="CPU target (%)"
        description="Changes to the limit take effect with Apply."
        error={error()}
      >
        <div class="settings-controls">
          <input
            type="number"
            aria-label="CPU target (%)"
            min="1"
            max="100"
            step="1"
            required
            disabled={disabled()}
            value={percent()}
            onInput={(event) => setPercent(event.currentTarget.value)}
            style={{ ...settingsFieldStyle, width: '80px', 'text-align': 'right' }}
          />
          <SettingsButton type="submit" disabled={!canApply()}>
            {/* Both labels take their space, so the button keeps its width. */}
            <span class="settings-button-label">
              <span data-hidden={saving() ? '' : undefined}>Apply</span>
              <span data-hidden={saving() ? undefined : ''}>Applying…</span>
            </span>
          </SettingsButton>
        </div>
      </SettingsRow>
    </form>
  );
}

function UpdateRow() {
  // Phases that permit a manual check. An allow-list keeps a future phase
  // from defaulting to "shown" the way excluding non-checkable phases would.
  const canCheckForUpdates = () =>
    ['idle', 'checking', 'up-to-date', 'available', 'error'].includes(updateStatus().phase);
  return (
    <SettingsRow
      label={
        updateStatus().currentVersion
          ? `Parallel Code v${updateStatus().currentVersion}`
          : 'Parallel Code'
      }
      error={
        updateStatus().phase === 'error' ? `Update check failed: ${updateStatus().error}` : null
      }
      description={
        // Always a line of text, so the outcome of a check doesn't move the rows below.
        <Switch fallback="Look for a newer version.">
          <Match when={updateStatus().phase === 'unsupported'}>
            Automatic updates are not available for this build. Download the latest release from
            GitHub to update.
          </Match>
          <Match when={updateStatus().phase === 'up-to-date'}>You are on the latest version.</Match>
          <Match when={updateStatus().phase === 'available'}>
            Version {updateStatus().latestVersion} is available. Use the update button in the
            sidebar to install.
          </Match>
          <Match when={updateStatus().phase === 'downloading'}>
            Downloading update… {updateStatus().downloadPercent}%
          </Match>
          <Match when={updateStatus().phase === 'downloaded'}>
            Version {updateStatus().latestVersion} is downloaded. Use the update button in the
            sidebar to restart &amp; install.
          </Match>
        </Switch>
      }
    >
      <Show when={canCheckForUpdates()}>
        <SettingsButton
          disabled={updateStatus().phase === 'checking'}
          onClick={() => void checkForUpdates()}
        >
          <SyncIcon size={14} />
          {updateStatus().phase === 'checking' ? 'Checking…' : 'Check for updates'}
        </SettingsButton>
      </Show>
      <Show when={updateStatus().phase === 'downloading'}>
        <div class="settings-progress">
          {/* scaleX, not width: progress events arrive often and a width
              transition relayouts on every frame. */}
          <div style={{ transform: `scaleX(${updateStatus().downloadPercent / 100})` }} />
        </div>
      </Show>
    </SettingsRow>
  );
}

function openIssue(kind: IssueKind) {
  const url = buildIssueUrl(kind, {
    version: updateStatus().currentVersion,
    runtime: describeRuntime(navigator.userAgent),
    agents: store.availableAgents.filter((a) => a.available !== false).map((a) => a.name),
  });
  void invoke(IPC.ShellOpenExternal, { url });
}

function openShortcuts() {
  // Settings lies above the shortcuts dialog, so it makes way.
  toggleSettingsDialog(false);
  toggleHelpDialog(true);
}

export function GeneralSettings() {
  onMount(() => void loadKeepAwake());
  return (
    <>
      <SettingsSection title="App">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Desktop notifications"
            checked={store.desktopNotificationsEnabled}
            onChange={setDesktopNotificationsEnabled}
            description="Show native notifications when tasks finish or need attention."
          />
          <SettingsCheckboxRow
            label="Resume agents on launch"
            checked={store.resumeAgentsOnLaunch}
            onChange={setResumeAgentsOnLaunch}
            description="Start the agent of every open task when the app opens. When off, agents wait until you click Resume, except in the task you last had open and in coordinator tasks with their sub-tasks."
          />
          <SettingsCheckboxRow
            label="Show feature tips"
            checked={store.featureHintsEnabled}
            onChange={setFeatureHintsEnabled}
            description="One-time tips when a feature first becomes useful, such as change tours. Turning this on shows every tip again."
          />
          <SettingsRow label="Keyboard shortcuts" description="See all shortcuts and change them.">
            <SettingsButton onClick={openShortcuts}>Open shortcuts</SettingsButton>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Power and performance">
        <SettingsGroup>
          <SettingsCheckboxRow
            label={KEEP_AWAKE_LABEL}
            checked={keepAwakeEnabled()}
            disabled={!keepAwakeLoaded()}
            onChange={(checked) => void setKeepAwake(checked)}
            description="Agents keep running and a paired phone can reach them. Closing a laptop lid may still put it to sleep."
          />
          <Show
            when={
              window.electron?.ipcRenderer && (osPlatform === 'darwin' || osPlatform === 'linux')
            }
          >
            <TaskCpuLimitSettings />
          </Show>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Updates">
        <SettingsGroup>
          <UpdateRow />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Help">
        <SettingsGroup>
          <SettingsRow
            label="Feedback"
            description="Opens a GitHub issue with your app version, OS and agents filled in. Nothing is sent until you submit it."
          >
            <div class="settings-controls">
              <SettingsButton onClick={() => openIssue('bug')}>Report a bug</SettingsButton>
              <SettingsButton onClick={() => openIssue('feature')}>
                Suggest a feature
              </SettingsButton>
            </div>
          </SettingsRow>
          <SettingsCheckboxRow
            label="Verbose logging"
            checked={store.verboseLogging}
            onChange={setVerboseLogging}
            description="Writes debug logs to the developer console. They may include file paths, branch names, commit messages and app activity, so review them before sharing."
          />
        </SettingsGroup>
      </SettingsSection>
    </>
  );
}
