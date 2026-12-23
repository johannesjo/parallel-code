import { Show, createSignal } from 'solid-js';
import { theme } from '../../lib/theme';
import {
  store,
  setDockerImage,
  setShareDockerAgentAuth,
  setConsultEnabled,
  setMcpOrchestrationEnabled,
  setAllowCrossProjectReads,
  setCoordinatorNotificationDelayMs,
  setMaxIndependentTasksPerCreator,
  setPreferUiMode,
  setDisableClaudeUiMode,
  setShowChatToolCalls,
  setDefaultSkipPermissions,
  setDefaultPropagateSkipPermissions,
  setAutoBabysit,
} from '../../store/store';
import { CustomAgentEditor } from '../CustomAgentEditor';
import { AgentEnvFileEditor } from '../AgentEnvFileEditor';
import {
  DEFAULT_COORDINATOR_CONCURRENT_TASKS,
  DEFAULT_INDEPENDENT_TASKS_PER_CREATOR,
  MAX_INDEPENDENT_TASKS_PER_CREATOR,
  MIN_INDEPENDENT_TASKS_PER_CREATOR,
} from '../../lib/coordinator-limits';
import { DEFAULT_DOCKER_IMAGE, PROJECT_DOCKERFILE_RELATIVE_PATH } from '../../lib/docker';
import { errMessage } from '../../lib/log';
import {
  SettingsCard,
  SettingsCheckboxRow,
  SettingsSection,
  settingsFieldStyle,
} from './settings-ui';

export function AgentSettings() {
  const [savingMcpSetting, setSavingMcpSetting] = createSignal(false);
  const [mcpSettingError, setMcpSettingError] = createSignal<string | null>(null);

  async function changeMcpOrchestration(enabled: boolean) {
    setSavingMcpSetting(true);
    setMcpSettingError(null);
    try {
      await setMcpOrchestrationEnabled(enabled);
    } catch (error) {
      setMcpSettingError(`Could not change agent orchestration: ${errMessage(error)}`);
    } finally {
      setSavingMcpSetting(false);
    }
  }

  const [savingCrossProject, setSavingCrossProject] = createSignal(false);
  const [crossProjectError, setCrossProjectError] = createSignal<string | null>(null);

  async function changeCrossProjectReads(enabled: boolean) {
    setSavingCrossProject(true);
    setCrossProjectError(null);
    try {
      await setAllowCrossProjectReads(enabled);
    } catch (error) {
      setCrossProjectError(`Could not change cross-project reads: ${errMessage(error)}`);
    } finally {
      setSavingCrossProject(false);
    }
  }
  return (
    <>
      <SettingsSection title="New task defaults">
        <SettingsCheckboxRow
          label="Start supported tasks in Chat"
          checked={store.preferUiMode}
          onChange={setPreferUiMode}
          description="Applies to new Claude Code and Codex tasks. Switch views in the task header."
        />
        <SettingsCheckboxRow
          label="Turn off Chat for Claude Code"
          checked={store.disableClaudeUiMode}
          onChange={setDisableClaudeUiMode}
          description="Claude conversations reopen in Terminal. An active Chat continues until you switch views."
        />
        <SettingsCheckboxRow
          label="Show tool calls in Chat"
          checked={store.showChatToolCalls}
          onChange={setShowChatToolCalls}
          description="List every command, file read and edit. Off: Chat shows what the agent changed, with the calls behind a count that opens them."
        />
        <SettingsCheckboxRow
          label="Dangerously skip all confirms by default"
          keywords="permissions"
          checked={store.defaultSkipPermissions}
          onChange={setDefaultSkipPermissions}
          description="Ticks “Dangerously skip all confirms” in every new task, so the agent never asks before it acts. Only for agents that have such a mode."
        />
      </SettingsSection>
      <SettingsSection title="Pull requests">
        <SettingsCheckboxRow
          label="Babysit new pull requests automatically"
          keywords="ci"
          checked={store.autoBabysit}
          onChange={setAutoBabysit}
          description="Turns on Babysit for each pull request you open from a task from now on, so failing checks, merge conflicts and review comments from people who can push to the repository go to its agent. Turning Babysit off on a task keeps it off for that pull request. Tasks Project chat created follow the choice in its menu instead."
        />
      </SettingsSection>
      <SettingsSection title="Orchestration">
        <SettingsCheckboxRow
          label="Allow agents to orchestrate tasks"
          keywords="mcp subtasks delegate coordinator"
          checked={store.mcpOrchestrationEnabled}
          disabled={savingMcpSetting()}
          onChange={(enabled) => void changeMcpOrchestration(enabled)}
          description="Claude Code, Codex and Copilot can start other tasks, give them instructions and check the results. Their own task needs its own worktree, and sub-tasks cannot start more tasks. To let your tasks message each other, also turn on “Allow peer access between tasks” in the project’s settings."
        />
        {/* Reserved under the toggle it reports on, so a failed save doesn't push the rows below. */}
        <span role="alert" style={{ 'font-size': '12px', color: theme.error, 'min-height': '1lh' }}>
          {mcpSettingError()}
        </span>
        <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
          Every sub-task runs its own agent, which uses your plan or API credits. A task has at most{' '}
          {DEFAULT_COORDINATOR_CONCURRENT_TASKS} sub-tasks running at once, unless you choose
          another number when you create it. That does not limit what they cost.
        </span>
        <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
          Agents that are already running can use this once you restart them; where the agent can
          resume, the conversation is kept. If you turn it off, tasks keep running and their
          worktrees stay, but agents can no longer start or steer other tasks.
        </span>
        {/* Disabled rather than hidden so toggling orchestration doesn't shift the rows below. */}
        <SettingsCheckboxRow
          label="Propagate skip-permissions to sub-tasks"
          keywords="subtasks"
          checked={store.defaultPropagateSkipPermissions}
          disabled={!store.mcpOrchestrationEnabled}
          onChange={setDefaultPropagateSkipPermissions}
          description="When a new task skips all confirms, its sub-tasks do so too. You can change this for each new task. Needs agent orchestration"
        />
        <SettingsCheckboxRow
          label="Allow agents to read tasks in other projects"
          checked={store.allowCrossProjectReads}
          disabled={!store.mcpOrchestrationEnabled || savingCrossProject()}
          onChange={(enabled) => void changeCrossProjectReads(enabled)}
          description="Agents can find tasks in your other projects and read their output and changes, but cannot message or change them. The first time an agent wants to read a project, you are asked; your answer holds until that agent is restarted. Turning this off takes back every permission at once. Only between tasks with their own worktree that are not sub-tasks. Needs agent orchestration"
        />
        <span role="alert" style={{ 'font-size': '12px', color: theme.error, 'min-height': '1lh' }}>
          {crossProjectError()}
        </span>
        <SettingsCheckboxRow
          label="Let agents consult other agents"
          checked={store.consultEnabled}
          onChange={setConsultEnabled}
          description="Agents in a task can ask Claude Code or Codex for a second opinion, run by Parallel Code with your login. The consulted agent reads the task's worktree, including uncommitted changes, but changes nothing; Codex can also read other files your account can, through its shell. Each consult uses your plan or API credits and stops after 15 minutes. Works without orchestration; not in Docker tasks, and Codex consults not on Windows yet. Restart open agent sessions to get the consult tools; use restart and resume to keep the conversation."
        />
        <SettingsCard setting="Child update delay (seconds)" keywords="subtasks">
          <label
            style={{
              display: 'flex',
              'align-items': 'center',
              gap: '10px',
            }}
          >
            <span style={{ 'font-size': '14px', color: theme.fg, 'white-space': 'nowrap' }}>
              Child update delay (seconds)
            </span>
            <input
              type="number"
              min="5"
              max="300"
              step="5"
              value={Math.round(store.coordinatorNotificationDelayMs / 1000)}
              onInput={(e) => {
                const seconds = Number(e.currentTarget.value);
                if (Number.isFinite(seconds)) {
                  setCoordinatorNotificationDelayMs(seconds * 1000);
                }
              }}
              style={{
                width: '80px',
                ...settingsFieldStyle,
                'font-size': '14px',
                'font-family': "'JetBrains Mono', monospace",
                'text-align': 'right',
              }}
            />
          </label>
          <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
            How long to wait after a sub-task finishes before its parent task is told. Default: 60
            seconds. A failed sub-task is reported sooner: after a quarter of this time, but at
            least 10 seconds.
          </span>
        </SettingsCard>
        <SettingsCard setting="Open independent tasks per task" keywords="limit">
          <label
            style={{
              display: 'flex',
              'align-items': 'center',
              gap: '10px',
            }}
          >
            <span style={{ 'font-size': '14px', color: theme.fg, 'white-space': 'nowrap' }}>
              Open independent tasks per task
            </span>
            <input
              type="number"
              min={MIN_INDEPENDENT_TASKS_PER_CREATOR}
              max={MAX_INDEPENDENT_TASKS_PER_CREATOR}
              step="1"
              value={store.maxIndependentTasksPerCreator}
              onInput={(e) => {
                const limit = Number(e.currentTarget.value);
                if (Number.isFinite(limit) && limit > 0) setMaxIndependentTasksPerCreator(limit);
              }}
              style={{
                width: '80px',
                ...settingsFieldStyle,
                'font-size': '14px',
                'font-family': "'JetBrains Mono', monospace",
                'text-align': 'right',
              }}
            />
          </label>
          <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
            Agents can also start independent tasks, which you review yourself like any other task.
            This is how many of them one agent may keep open; closing or merging one makes room for
            the next. It stops an agent from starting tasks without end. Default:{' '}
            {DEFAULT_INDEPENDENT_TASKS_PER_CREATOR}.
          </span>
        </SettingsCard>
      </SettingsSection>
      <Show when={store.dockerAvailable}>
        <SettingsSection title="Docker isolation">
          <SettingsCard setting="Default image">
            <label
              style={{
                display: 'flex',
                'align-items': 'center',
                gap: '10px',
              }}
            >
              <span style={{ 'font-size': '14px', color: theme.fg, 'white-space': 'nowrap' }}>
                Default image
              </span>
              <input
                type="text"
                value={store.dockerImage}
                onInput={(e) => setDockerImage(e.currentTarget.value)}
                placeholder={DEFAULT_DOCKER_IMAGE}
                style={{
                  flex: '1',
                  ...settingsFieldStyle,
                  'font-size': '14px',
                  'font-family': "'JetBrains Mono', monospace",
                }}
              />
            </label>
            <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
              Docker image used when "Run in Docker container" is enabled for a task. The agent runs
              inside the container with only the project directory mounted.
            </span>
            <div style={{ 'font-size': '11px', color: theme.fgMuted, 'margin-top': '4px' }}>
              Projects with a{' '}
              <code style={{ 'font-family': "'JetBrains Mono', monospace", 'font-size': '11px' }}>
                {PROJECT_DOCKERFILE_RELATIVE_PATH}
              </code>{' '}
              will use a project-specific image instead.
            </div>
          </SettingsCard>
          <SettingsCheckboxRow
            label="Share agent auth across Linux containers"
            keywords="login"
            checked={store.shareDockerAgentAuth}
            onChange={setShareDockerAgentAuth}
            description="Sign in once per agent instead of in every container. The sign-in is kept in ~/.parallel-code/agent-auth on this computer, where later containers find it."
          />
        </SettingsSection>
      </Show>
      <SettingsSection title="Custom agents">
        <CustomAgentEditor />
      </SettingsSection>
      <SettingsSection title="Agent environment">
        <AgentEnvFileEditor />
      </SettingsSection>
    </>
  );
}
