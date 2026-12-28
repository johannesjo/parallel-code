import { type BrowserWindow, dialog } from 'electron';
import type { McpRuntimeOptions } from './mcp-runtime.js';

/** Asks the user before an agent reads or starts tasks in another project. */
export function createCrossProjectDialogs(
  win: BrowserWindow,
): Pick<McpRuntimeOptions, 'confirmCrossProjectRead' | 'confirmCrossProjectCreate'> {
  // Read and create confirmations queue separately; native dialogs must not stack on top.
  let dialogQueue: Promise<unknown> = Promise.resolve();
  const oneDialogAtATime = <T>(show: () => Promise<T>): Promise<T> => {
    const shown = dialogQueue.then(show);
    dialogQueue = shown.catch(() => undefined);
    return shown;
  };

  return {
    confirmCrossProjectRead: (request) =>
      oneDialogAtATime(async () => {
        if (win.isDestroyed()) throw new Error('Desktop app is not available');
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Allow reading another project?',
          message: `An agent in project "${request.projectName}" wants to read tasks in project "${request.targetProjectName}".`,
          // Task names can come from agents, so the name stays out of the headline the user acts on.
          detail: `Asking task: ${request.taskName.slice(0, 80)}\n\nIf you allow it, this agent session can read the output and diffs of that project’s top-level tasks until the session ends. It cannot send them prompts or change anything there.`,
          buttons: ['Allow', 'Deny'],
          // Deny is the default: Enter or Escape on an unexpected dialog must not grant access.
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      }),
    confirmCrossProjectCreate: (request) =>
      oneDialogAtATime(async () => {
        if (win.isDestroyed()) throw new Error('Desktop app is not available');
        // Agent-chosen text: flattened so a newline cannot forge lines of the dialog.
        const line = (value: string, max: number) =>
          value.replace(/\s+/g, ' ').trim().slice(0, max);
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Allow starting a task in another project?',
          message: `An agent in project "${request.projectName}" wants to start a task in project "${request.targetProjectName}".`,
          // Task names can come from agents, so they stay out of the headline the user acts on.
          detail: `Asking task: ${line(request.taskName, 80)}
New task: ${line(request.newTaskName, 80)}
Prompt: ${line(request.newTaskPrompt, 300)}

If you allow it, this agent session can start more tasks in that project until the session ends without asking again. The new task uses the asking task's agent and sandbox in its own worktree, and starts with permission prompts on.`,
          buttons: ['Allow', 'Deny'],
          // Deny is the default: Enter or Escape on an unexpected dialog must not grant access.
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      }),
  };
}
