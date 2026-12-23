import { For } from 'solid-js';
import { store, setAgentEnvFile } from '../store/store';
import { SettingsGroup, SettingsSection, SettingsText } from './settings/settings-ui';

/**
 * Lets each agent point at a `KEY=VALUE` file supplying credentials its CLI needs
 * (ANTHROPIC_API_KEY, CODEX_API_KEY, ANTHROPIC_CUSTOM_HEADERS, …). Only the path is
 * persisted — secrets stay in the file, and the file is re-read on every spawn.
 */
export function AgentEnvFileEditor() {
  return (
    <SettingsSection
      title="Agent environment"
      description={
        <>
          For agents that need an API key or custom headers: a file of <code>KEY=VALUE</code> lines,
          read each time the agent starts. Quote values that contain <code>#</code> or newlines, as
          in a <code>.env</code> file. Keep it outside your repos: anything that can write it runs
          code as the agent.
        </>
      }
    >
      <SettingsGroup>
        <For each={store.availableAgents.filter((a) => a.available !== false)}>
          {(agent) => (
            <SettingsText
              label={agent.name}
              value={store.agentEnvFiles[agent.id]}
              onInput={(path) => setAgentEnvFile(agent.id, path)}
              placeholder="e.g. ~/.config/agent.env"
            />
          )}
        </For>
      </SettingsGroup>
    </SettingsSection>
  );
}
