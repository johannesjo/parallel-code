import { Show } from 'solid-js';
import { DEFAULT_DOCKER_IMAGE, PROJECT_DOCKERFILE_RELATIVE_PATH } from '../../lib/docker';
import {
  setAutoTrustFolders,
  setDefaultSkipPermissions,
  setDockerImage,
  setKeepWarmEnabled,
  setKeepWarmIntervalMinutes,
  setKeepWarmMaxHours,
  setShareDockerAgentAuth,
  store,
} from '../../store/store';
import {
  DEFAULT_KEEP_WARM_INTERVAL_MINUTES,
  DEFAULT_KEEP_WARM_MAX_HOURS,
  MAX_KEEP_WARM_INTERVAL_MINUTES,
  MAX_KEEP_WARM_MAX_HOURS,
  MIN_KEEP_WARM_INTERVAL_MINUTES,
  MIN_KEEP_WARM_MAX_HOURS,
} from '../../store/keep-warm-policy';
import { AgentEnvFileEditor } from '../AgentEnvFileEditor';
import { CustomAgentEditor } from '../CustomAgentEditor';
import {
  SettingsCheckboxRow,
  SettingsGroup,
  SettingsNote,
  SettingsNumber,
  SettingsSection,
  SettingsText,
} from './settings-ui';

export function AgentSettings() {
  return (
    <>
      <SettingsSection title="Permissions">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Auto-trust folders"
            checked={store.autoTrustFolders}
            onChange={setAutoTrustFolders}
            description="Accept trust and permission dialogs from agents for you, except ones that mention things like deleting or credentials."
          />
          <SettingsCheckboxRow
            label="Dangerously skip all confirms by default"
            checked={store.defaultSkipPermissions}
            onChange={setDefaultSkipPermissions}
            description="Pre-ticks this option for every new task, so its agent runs without asking for confirmation. Only for agents that support it."
          />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Prompt cache">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Keep idle conversations' prompt cache warm"
            checked={store.keepWarmEnabled}
            onChange={setKeepWarmEnabled}
            description={
              'Sends an open Claude Code task that sits idle at its prompt a tiny prompt, answered with a bare "ok", before its cache expires. Tasks that need you, hold a draft, have something queued or are driven by a coordinator are left alone.'
            }
          />
          {/* Disabled rather than hidden, so the switch above doesn't move what follows. */}
          <SettingsNumber
            label="Ping after idle (minutes)"
            value={store.keepWarmIntervalMinutes}
            min={MIN_KEEP_WARM_INTERVAL_MINUTES}
            max={MAX_KEEP_WARM_INTERVAL_MINUTES}
            disabled={!store.keepWarmEnabled}
            onChange={setKeepWarmIntervalMinutes}
            description={`Must stay under the cache's 60 minutes. Default: ${DEFAULT_KEEP_WARM_INTERVAL_MINUTES}.`}
          />
          <SettingsNumber
            label="Stop after (hours)"
            value={store.keepWarmMaxHours}
            min={MIN_KEEP_WARM_MAX_HOURS}
            max={MAX_KEEP_WARM_MAX_HOURS}
            disabled={!store.keepWarmEnabled}
            onChange={setKeepWarmMaxHours}
            description={`A task untouched this long after its first ping is left to go cold; using it starts over. Default: ${DEFAULT_KEEP_WARM_MAX_HOURS}.`}
          />
        </SettingsGroup>
        <SettingsNote>
          On a subscription, Claude Code caches a conversation for an hour. Coming back later writes
          the whole context again, at about twice the input price; a prompt within the hour reads it
          back at about a tenth. Each ping costs one such read, so this pays off for breaks of a few
          hours. In extra usage the cache lasts five minutes, and pings achieve nothing.
        </SettingsNote>
      </SettingsSection>
      <SettingsSection
        title="Custom agents"
        description="Any other terminal agent, offered beside the built-in ones when you start a task."
      >
        <CustomAgentEditor />
      </SettingsSection>
      <AgentEnvFileEditor />
      <Show when={store.dockerAvailable}>
        <SettingsSection
          title="Docker isolation"
          description="For tasks with “Run in Docker container” on. Their agent runs inside the container with only the project directory mounted."
        >
          <SettingsGroup>
            <SettingsText
              label="Default image"
              value={store.dockerImage}
              onInput={setDockerImage}
              placeholder={DEFAULT_DOCKER_IMAGE}
              description={
                <>
                  A project with a <code>{PROJECT_DOCKERFILE_RELATIVE_PATH}</code> uses its own
                  image instead.
                </>
              }
            />
            <SettingsCheckboxRow
              label="Share agent auth across Linux containers"
              checked={store.shareDockerAgentAuth}
              onChange={setShareDockerAgentAuth}
              description="Keeps agent logins in a folder of yours on this computer, so you sign in once per agent instead of once per container."
            />
          </SettingsGroup>
        </SettingsSection>
      </Show>
    </>
  );
}
