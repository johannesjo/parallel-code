import { createStore, reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import {
  isAgentBackgroundWork,
  type BackgroundWorkItem,
} from '../../electron/shared/background-work';

const [work, setWork] = createStore<Record<string, BackgroundWorkItem[] | undefined>>({});

/** The sub-agents and background commands an agent runs now, as its hooks last said. Reactive. */
export function agentBackgroundWork(agentId: string): readonly BackgroundWorkItem[] {
  return work[agentId] ?? [];
}

/** Subscribe to background work reports from the main process; returns the unsubscribe. */
export function startAgentBackgroundWorkListener(): () => void {
  const off = window.electron.ipcRenderer.on(IPC.AgentBackgroundWork, (data: unknown) => {
    if (!isAgentBackgroundWork(data)) return;
    // Removing the key on an empty list keeps the store from holding every agent ever seen.
    setWork(data.agentId, data.work.length > 0 ? reconcile(data.work) : undefined);
  });
  return () => {
    off();
    setWork(reconcile({}));
  };
}
