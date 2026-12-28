import { createSignal } from 'solid-js';
import {
  DEFAULT_COORDINATOR_CONCURRENT_TASKS,
  DEFAULT_INDEPENDENT_TASKS_PER_CREATOR,
  MAX_INDEPENDENT_TASKS_PER_CREATOR,
  MIN_INDEPENDENT_TASKS_PER_CREATOR,
} from '../../lib/coordinator-limits';
import { errMessage } from '../../lib/log';
import {
  setAllowCrossProjectReads,
  setAllowCrossProjectTasks,
  setConsultEnabled,
  setCoordinatorNotificationDelayMs,
  setDefaultPropagateSkipPermissions,
  setMaxIndependentTasksPerCreator,
  setMcpOrchestrationEnabled,
  store,
} from '../../store/store';
import {
  SettingsCheckboxRow,
  SettingsGroup,
  SettingsNote,
  SettingsNumber,
  SettingsSection,
} from './settings-ui';

/** A switch the backend has to accept first: it is locked meanwhile, and says why if refused. */
function createBackendSwitch(failure: string, save: (enabled: boolean) => Promise<void>) {
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  async function change(enabled: boolean) {
    setSaving(true);
    setError(null);
    try {
      await save(enabled);
    } catch (err) {
      setError(`${failure}: ${errMessage(err)}`);
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, change: (enabled: boolean) => void change(enabled) };
}

/** Agents working with other agents: starting tasks, reading other projects, asking for advice. */
export function OrchestrationSettings() {
  const orchestration = createBackendSwitch(
    'Could not change agent orchestration',
    setMcpOrchestrationEnabled,
  );
  const crossProject = createBackendSwitch(
    'Could not change cross-project reads',
    setAllowCrossProjectReads,
  );
  const crossProjectTasks = createBackendSwitch(
    'Could not change cross-project tasks',
    setAllowCrossProjectTasks,
  );
  return (
    <>
      <SettingsSection title="Tasks started by agents">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Allow agents to orchestrate tasks"
            keywords="mcp subtasks delegate coordinator"
            checked={store.mcpOrchestrationEnabled}
            disabled={orchestration.saving()}
            error={orchestration.error()}
            onChange={orchestration.change}
            description="Supported agents in top-level worktree tasks can create and manage Parallel Code tasks. Each child task is another agent session, which your provider may charge for."
          />
          {/* Disabled rather than hidden, so the switch above doesn't move what follows. */}
          <SettingsCheckboxRow
            label="Propagate skip-permissions to sub-tasks"
            keywords="subtasks"
            checked={store.defaultPropagateSkipPermissions}
            disabled={!store.mcpOrchestrationEnabled}
            onChange={setDefaultPropagateSkipPermissions}
            description="Pre-ticks Propagate to sub-tasks when you start a worktree task that skips permissions."
          />
          <SettingsNumber
            label="Open independent tasks per task"
            keywords="limit"
            value={store.maxIndependentTasksPerCreator}
            min={MIN_INDEPENDENT_TASKS_PER_CREATOR}
            max={MAX_INDEPENDENT_TASKS_PER_CREATOR}
            onChange={setMaxIndependentTasksPerCreator}
            description={`How many independent tasks one agent may keep open, so it can't start worktrees in a loop. Closing or merging one frees a slot. Further tasks from Project chat wait in line for one; any other agent is refused. Default: ${DEFAULT_INDEPENDENT_TASKS_PER_CREATOR}.`}
          />
          <SettingsNumber
            label="Child update delay (seconds)"
            keywords="subtasks"
            value={Math.round(store.coordinatorNotificationDelayMs / 1000)}
            min={5}
            max={300}
            step={5}
            onChange={(seconds) => setCoordinatorNotificationDelayMs(seconds * 1000)}
            description="How long to wait before telling the parent that a child task completed. Failed ones are reported after a quarter of it, at least 10 seconds. Default: 60."
          />
        </SettingsGroup>
        <SettingsNote>
          Up to {DEFAULT_COORDINATOR_CONCURRENT_TASKS} child tasks of a parent run at once, unless
          you change its limit in the task. That is not a spending cap. After turning orchestration
          on, restart and resume agent sessions that lack its tools. Turning it off blocks new
          actions; existing tasks keep running and their worktrees stay.
        </SettingsNote>
      </SettingsSection>
      <SettingsSection title="Other projects">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Allow agents to read tasks in other projects"
            checked={store.allowCrossProjectReads}
            disabled={!store.mcpOrchestrationEnabled || crossProject.saving()}
            error={crossProject.error()}
            onChange={crossProject.change}
            description="Agents in top-level worktree tasks can see such tasks in your other projects. You are asked, once per project and agent session, before they read the output or diffs. They cannot prompt or change these tasks. Turning this off revokes every approval at once. Needs agent orchestration."
          />
          <SettingsCheckboxRow
            label="Allow agents to start tasks in other projects"
            checked={store.allowCrossProjectTasks}
            disabled={!store.mcpOrchestrationEnabled || crossProjectTasks.saving()}
            error={crossProjectTasks.error()}
            onChange={crossProjectTasks.change}
            description="Agents in top-level worktree tasks can start a task in another of your projects, for example to fix a bug in a library you also work on. You are asked, once per project and agent session, and shown the first task's whole prompt; Project chat proposes a card instead while it confirms tasks. The task uses the asking agent, starts with permission prompts on, and runs in Docker when that agent does, in the other project's own image once built. Turning this off revokes every approval at once. Needs agent orchestration."
          />
        </SettingsGroup>
        <SettingsNote>
          Agents within one project see each other's tasks only if its project settings allow peer
          access.
        </SettingsNote>
      </SettingsSection>
      <SettingsSection title="Second opinions">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Let agents consult other agents"
            checked={store.consultEnabled}
            onChange={setConsultEnabled}
            description="Agents in a task can ask Claude Code or Codex a question, run with your login and using your plan or API credits. The consulted agent reads the task's worktree, including uncommitted changes, but changes nothing. Codex can also read other files your account can."
          />
        </SettingsGroup>
        <SettingsNote>
          Works without orchestration. Each consult stops after 15 minutes. Not available in Docker
          tasks, and Codex can't be consulted on Windows yet. Restart and resume open agent sessions
          to give them the consult tools.
        </SettingsNote>
      </SettingsSection>
    </>
  );
}
