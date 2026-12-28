import { store } from './core';
import { setTaskFocusedPanel } from './focused-panel';
import { revealTaskPromptInput } from './prompt-input-visibility';
import { setPrefillPrompt } from './tasks';
import { setTaskPromptDraftActive } from './task-input';

/**
 * Prefills the task's prompt input for the user to read, edit and send.
 * Appended so an unsent draft survives.
 */
export function stageTaskPrompt(taskId: string, text: string): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const draft = task.prefillPrompt ?? task.promptDraft ?? '';
  setTaskPromptDraftActive(taskId, true);
  revealTaskPromptInput(taskId);
  setPrefillPrompt(taskId, [draft, text].filter(Boolean).join('\n\n'));
  queueMicrotask(() => {
    if (store.tasks[taskId]) setTaskFocusedPanel(taskId, 'prompt');
  });
}
