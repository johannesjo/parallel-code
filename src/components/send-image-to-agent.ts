import { IPC } from '../../electron/ipc/channels';
import type { ChatImage } from '../../electron/shared/agent-chat-types';
import { topDialog } from '../lib/dialog-stack';
import { invoke } from '../lib/ipc';
import { notesText } from '../lib/marked-image';
import { escapePath } from '../lib/terminalDrop';
import { agentChatProvider, isAgentChat } from '../store/agent-chat';
import { aiTerminalPanelId, setTaskFocusedPanel } from '../store/focused-panel';
import { isLandedTaskState } from '../store/landing';
import { store } from '../store/core';
import { sendPrompt } from '../store/tasks';
import { appendComposerImages, composerMemoryFor } from './chat/composer-memory';
import type { ImageDestination } from './MarkedImageActions';

/** The originating agent when known, or the task's main agent for shell and card links. */
export function imageDestinationForTask(
  taskId: string,
  agentId = store.tasks[taskId]?.agentIds[0],
): ImageDestination | undefined {
  const task = store.tasks[taskId];
  if (!task || !agentId || !task.agentIds.includes(agentId) || isLandedTaskState(task.landingState))
    return undefined;
  const chat = isAgentChat(task, agentId);
  return {
    kind: chat ? 'chat' : 'agent',
    deliver: async (image, message = '') => {
      const current = store.tasks[taskId];
      if (!current?.agentIds.includes(agentId) || isLandedTaskState(current.landingState))
        throw new Error('This task no longer has an available agent.');
      if (isAgentChat(current, agentId) !== chat)
        throw new Error(
          'The task switched between chat and terminal. Reopen the image to continue.',
        );

      if (chat) attachToChat(taskId, agentId, image);
      else {
        const text =
          [message.trim(), notesText([image])].filter(Boolean).join('\n\n') ||
          'Please look at the attached image.';
        // Terminal agents read saved images by path, like a pasted screenshot.
        const path = await invoke<string>(IPC.SaveDroppedImage, {
          name: image.name,
          data: image.data,
        });
        await sendPrompt(taskId, agentId, `${text}\n\n${escapePath(path)}`);
      }
    },
    reveal: chat
      ? () =>
          queueMicrotask(() => {
            // A card can open the viewer over Finish. Leave the keyboard with that dialog.
            if (!topDialog() && store.activeTaskId === taskId)
              setTaskFocusedPanel(taskId, aiTerminalPanelId(agentId));
          })
      : undefined,
  };
}

function attachToChat(taskId: string, agentId: string, image: ChatImage) {
  const task = store.tasks[taskId];
  const provider = agentChatProvider(agentId);
  const agentName = provider === 'claude' ? 'Claude' : 'Codex';
  const savedThread = provider === 'claude' ? task.claudeChatSessionId : task.codexChatThreadId;
  const threadId = store.agents[agentId]?.chatState?.threadId ?? savedThread;
  // An attachment keyed to a starting chat would be stranded when its thread arrives.
  if (!threadId) throw new Error('The chat hasn’t opened a conversation yet.');
  appendComposerImages(composerMemoryFor(task, agentName, threadId), [image]);
}
