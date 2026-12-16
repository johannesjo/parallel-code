import { createSignal } from 'solid-js';
import type { Project } from '../store/types';
import { activeDocumentPath, documentStore } from './store';
import { sendToDocumentAgent } from './agent-task';
import { buildCommentsPrompt } from './interactive-prompt';
import { showNotification } from '../store/notification';
import { errMessage } from '../lib/log';

// Shared by every Send button, so a click on one while another is still typing
// cannot send the comments twice.
const [sending, setSending] = createSignal(false);

/** Whether open comments are on their way to the agent. */
export const sendingComments = sending;

/** The open comments on the document in view. A question an agent is still
 *  answering is left out: it would be answered twice. */
export function openComments() {
  return documentStore.annotations.filter(
    (a) => a.anchor.path === activeDocumentPath() && !a.resolved && a.answerStatus !== 'pending',
  );
}

/** Hands every open comment to the agent in one message. They stay open: only
 *  the user can tell whether the agent's edit settled them. */
export async function sendOpenComments(project: Project): Promise<void> {
  const path = activeDocumentPath();
  const open = openComments();
  if (!path || open.length === 0 || sending()) return;
  setSending(true);
  try {
    await sendToDocumentAgent(project, buildCommentsPrompt(path, open));
  } catch (err) {
    showNotification(errMessage(err));
  } finally {
    setSending(false);
  }
}
