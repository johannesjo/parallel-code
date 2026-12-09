import { cardTaskState } from '../components/board/task-state';
import { store } from '../store/core';
import { mostPressingAttention } from '../store/sidebar-attention';
import { isAgentIdle } from '../store/taskStatus';
import { agentBackgroundWork } from '../store/agent-background-work';
import { buildVizSnapshot } from './snapshot';
import type { VizAgentStatus, VizSnapshot } from './types';

function agentStatus(agentId: string, exited: boolean): VizAgentStatus {
  if (exited) return 'exited';
  return isAgentIdle(agentId) ? 'idle' : 'working';
}

/** The app as a visualization sees it right now. Reactive: read it in an effect or memo. */
export function liveVizSnapshot(): VizSnapshot {
  return buildVizSnapshot({
    projects: store.projects,
    // The order also lists terminals, which are not tasks.
    tasks: store.taskOrder.flatMap((id) => store.tasks[id] ?? []),
    taskState: (taskId) => cardTaskState(store.tasks[taskId]),
    lines: (taskId) => {
      // Only the numbers: a fresh object per git poll would still serialize the same.
      const { lines_added: added, lines_removed: removed } = store.taskGitStatus[taskId] ?? {};
      return added === undefined || removed === undefined ? undefined : { added, removed };
    },
    attention: mostPressingAttention,
    agent: (agentId) => {
      const agent = store.agents[agentId];
      if (!agent) return undefined;
      const status = agentStatus(agentId, agent.status === 'exited');
      // An agent that exited mid-run never reports its work's end.
      const work = status === 'exited' ? [] : agentBackgroundWork(agentId);
      return {
        name: agent.def.name,
        status,
        ...(work.length > 0
          ? { work: work.map(({ id, kind, since }) => ({ id, kind, since })) }
          : {}),
      };
    },
  });
}
