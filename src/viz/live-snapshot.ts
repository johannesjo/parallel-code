import { cardTaskState } from '../components/board/task-state';
import { store } from '../store/core';
import { isAgentIdle } from '../store/taskStatus';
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
    agent: (agentId) => {
      const agent = store.agents[agentId];
      return (
        agent && {
          name: agent.def.name,
          status: agentStatus(agentId, agent.status === 'exited'),
        }
      );
    },
  });
}
