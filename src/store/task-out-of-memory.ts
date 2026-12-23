import { IPC } from '../../electron/ipc/channels';
import { store } from './core';
import { showNotification } from './notification';

/**
 * Says why a program in a task ended, which its agent only sees as "Killed".
 * Returns the unsubscribe.
 */
export function startTaskOutOfMemoryListener(): () => void {
  return window.electron.ipcRenderer.on(IPC.TaskOutOfMemory, (taskId: unknown) => {
    const name = typeof taskId === 'string' ? store.tasks[taskId]?.name : undefined;
    // No blame: another program may have used the memory. Git hooks and documents have no task.
    const program = name ? `a program in “${name}”` : 'a program Parallel Code had started';
    showNotification(`Memory ran short, so ${program} was stopped.`, { tone: 'error' });
  });
}
