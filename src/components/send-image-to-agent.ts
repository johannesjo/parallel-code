import { IPC } from '../../electron/ipc/channels';
import { validateChatImages, type ChatImage } from '../../electron/shared/agent-chat-types';
import { invoke } from '../lib/ipc';
import { notesText } from '../lib/marked-image';
import { escapePath } from '../lib/terminalDrop';
import { isAgentChat } from '../store/agent-chat';
import { sendPrompt, store } from '../store/store';

/**
 * Sends a marked-up image and its comments to an agent: attached in a chat, as
 * a saved file's path in a terminal, where agents attach images from paths.
 */
export async function sendImageToAgent(
  taskId: string,
  agentId: string,
  image: ChatImage,
): Promise<void> {
  const comments = notesText([image]) || 'Please look at the attached image.';
  if (isAgentChat(store.tasks[taskId], agentId)) {
    // Only chats carry the image itself, so only they limit its size.
    validateChatImages([image]);
    await sendPrompt(taskId, agentId, comments, { images: [image] });
    return;
  }
  // Saved where pasted screenshots go, so the agent reads it like one.
  const path = await invoke<string>(IPC.SaveDroppedImage, { name: image.name, data: image.data });
  await sendPrompt(taskId, agentId, `${comments}\n\n${escapePath(path)}`);
}
