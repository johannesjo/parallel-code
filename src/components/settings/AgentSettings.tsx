import { Show } from 'solid-js';
import { DEFAULT_DOCKER_IMAGE, PROJECT_DOCKERFILE_RELATIVE_PATH } from '../../lib/docker';
import {
  setAutoTrustFolders,
  setDefaultSkipPermissions,
  setDockerImage,
  setShareDockerAgentAuth,
  store,
} from '../../store/store';
import { AgentEnvFileEditor } from '../AgentEnvFileEditor';
import { CustomAgentEditor } from '../CustomAgentEditor';
import { SettingsCheckboxRow, SettingsGroup, SettingsSection, SettingsText } from './settings-ui';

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
              keywords="login"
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
