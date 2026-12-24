import { Match, onMount, Show, Switch } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { buildIssueUrl, describeRuntime, type IssueKind } from '../../lib/issue-report';
import { invoke } from '../../lib/ipc';
import {
  KEEP_AWAKE_LABEL,
  keepAwakeEnabled,
  keepAwakeLoaded,
  loadKeepAwake,
  setKeepAwake,
} from '../../lib/keep-awake';
import { setFeatureHintsEnabled } from '../../store/onboarding';
import {
  checkForUpdates,
  setDesktopNotificationsEnabled,
  setResumeAgentsOnLaunch,
  setVerboseLogging,
  store,
  toggleHelpDialog,
  updateStatus,
} from '../../store/store';
import { SyncIcon } from '../icons';
import {
  SettingsButton,
  SettingsCheckboxRow,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from './settings-ui';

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
      keywords="upgrade release"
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
          <Match when={updateStatus().phase === 'installing'}>
            Version {updateStatus().latestVersion} is being installed. It runs from the next start.
          </Match>
        </Switch>
      }
    >
      <Show when={canCheckForUpdates()}>
        <SettingsButton
          disabled={updateStatus().phase === 'checking'}
          busy={updateStatus().phase === 'checking'}
          busyLabel="Checking…"
          onClick={() => void checkForUpdates()}
        >
          <SyncIcon size={14} />
          Check for updates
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

export function GeneralSettings() {
  onMount(() => void loadKeepAwake());
  return (
    <>
      <SettingsSection title="App">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Desktop notifications"
            keywords="alerts"
            checked={store.desktopNotificationsEnabled}
            onChange={setDesktopNotificationsEnabled}
            description="Show native notifications when tasks finish or need attention."
          />
          <SettingsCheckboxRow
            label="Resume agents on launch"
            keywords="startup"
            checked={store.resumeAgentsOnLaunch}
            onChange={setResumeAgentsOnLaunch}
            description="Start the agent of every open task when the app opens. When off, agents wait until you click Resume, except in the task you last had open and in coordinator tasks with their sub-tasks."
          />
          <SettingsCheckboxRow
            label="Show feature tips"
            keywords="hints"
            checked={store.featureHintsEnabled}
            onChange={setFeatureHintsEnabled}
            description="One-time tips when a feature first becomes useful, such as change tours. Turning this on shows every tip again."
          />
          <SettingsRow label="Keyboard shortcuts" description="See all shortcuts and change them.">
            <SettingsButton onClick={() => toggleHelpDialog(true)}>Open shortcuts</SettingsButton>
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
            keywords="problem idea"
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
