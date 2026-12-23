import { createSignal } from 'solid-js';
import type { Project } from '../store/types';
import {
  activeDocumentPath,
  annotationEdit,
  documentStore,
  forgetSentPrompt,
  prepareDocumentForAgent,
  removeSentAnnotations,
  returnDocumentPrompt,
  setCommentMessage,
} from './store';
import { agentFilePath, sendToDocumentTask } from './document-task';
import { openComments } from './comment-list';
import { buildCommentsPrompt } from './interactive-prompt';
import { showNotification } from '../store/notification';
import { errMessage } from '../lib/log';

const [sending, setSending] = createSignal(false);

/** The optional note to the agent that goes ahead of the comments. */
export const commentMessage = () => documentStore.commentMessage;
/** Whether comments are on their way to the agent; a second click must not send them twice. */
export const sendingComments = sending;
export const editingComments = () =>
  openComments().some((a) => annotationEdit(a.id).draft !== undefined);

/**
 * Hands every comment on the document, with the optional message first, to the
 * task's agent as one prompt. Once the agent has it the comments leave the
 * list: the request stays in the terminal and the result in History. While the
 * prompt waits for a busy agent they stay, so nothing is lost if it never goes
 * out; "Take back" returns the message to its field.
 */
export async function sendOpenComments(project: Project): Promise<void> {
  const path = activeDocumentPath();
  const comments = openComments();
  if (!path || comments.length === 0 || sending() || editingComments()) return;
  const note = commentMessage();
  const restore = () => {
    if (note) returnDocumentPrompt(project.id, path, note);
  };
  const stillHere = () => documentStore.projectId === project.id && activeDocumentPath() === path;
  const sent = comments.map(({ id, updatedAt, text }) => ({ id, updatedAt, text }));
  setSending(true);
  try {
    await sendToDocumentTask(
      project,
      buildCommentsPrompt(agentFilePath(project, path), comments, note),
      {
        beforeDelivery: () => prepareDocumentForAgent(project, path),
        onDelivered: () => removeSentAnnotations(project.path, sent),
        onTakenBack: restore,
      },
    );
    if (stillHere() && commentMessage() === note) setCommentMessage('');
    else if (!stillHere() && note) forgetSentPrompt(project.id, path, note);
  } catch (err) {
    if (!stillHere()) restore();
    showNotification(errMessage(err), { tone: 'error' });
  } finally {
    setSending(false);
  }
}
