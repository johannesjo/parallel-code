import { createComputed, createEffect, on, type Accessor } from 'solid-js';
import { taskUsesAgentChat } from '../store/agent-chat';
import { store } from '../store/core';
import { revealTaskPromptInput } from '../store/prompt-input-visibility';
import { clearInitialPrompt } from '../store/tasks';

export function hasUserPromptDraftText(text: string, stagedText?: string): boolean {
  const value = text.trim();
  if (!value) return false;
  return value !== stagedText?.trim();
}

/** Brings what others did to the task's stored draft into the terminal prompt box. */
export function createPromptDraftSync(
  props: { taskId: string },
  text: Accessor<string>,
  setText: (value: string) => void,
): void {
  const draft = () => store.tasks[props.taskId]?.promptDraft;
  // The store drops the draft itself once the terminal has submitted the same text.
  createEffect(
    on(draft, (current, previous) => {
      if (!current && previous && text() === previous) setText('');
    }),
  );
  // The chat edits the same draft while this box is hidden. Computed, not an effect: the switch
  // also restarts the agent, which queues the auto-send effect ahead of any effect here, and it
  // would put the queued first prompt over the user's edit.
  createComputed(
    on(
      () => taskUsesAgentChat(store.tasks[props.taskId]),
      (inChat, wasInChat) => {
        if (inChat || !wasInChat) return;
        const current = draft() ?? '';
        setText(current);
        const queued = store.tasks[props.taskId]?.initialPrompt?.trim();
        if (!current.trim() || current.trim() === queued) return;
        // An edit replaces the queued prompt, and waits for the user to send it.
        if (queued) clearInitialPrompt(props.taskId);
        revealTaskPromptInput(props.taskId);
      },
    ),
  );
}
