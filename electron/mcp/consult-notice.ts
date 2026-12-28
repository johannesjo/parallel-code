import { getAgentInputBlocker, getAgentPromptSnapshot, writeAgentPrompt } from '../ipc/pty.js';
import { getAgentPromptReadiness } from '../shared/prompt-detect.js';
import { agentChatOfSession, chatAcceptsPrompt, chatForSession } from '../chat/peer-sessions.js';
import type { AgentChat } from '../chat/types.js';
import { warn as logWarn } from '../log.js';
import type { ConsultService } from './consult.js';

// The prompt must stay ready this long, as for peer messages: status repaints can show a
// prompt for a moment while the agent is still working.
const READY_FOR_MS = 1_500;

// The renderer polls every 500ms but skips polls while the user has a draft; a gap longer
// than this means the readiness streak was not observed and must start again.
const MAX_POLL_GAP_MS = 1_000;

const readySince = new Map<string, { since: number; seen: number }>();
const delivering = new Set<string>();

/**
 * Types a finished consult's one-line notice into the asking agent once its prompt is
 * ready, or sends it as a message when the agent runs in the Chat view. The renderer
 * calls this only when its own checks pass (no unsent draft, the session alive); this
 * side owns the terminal checks and the write. A write that may have landed is never
 * retried, so a notice is typed at most once.
 */
export async function deliverConsultNotice(
  service: ConsultService,
  consultId: string,
  now = Date.now(),
): Promise<void> {
  const notice = service.pendingNotice(consultId);
  if (!notice) {
    readySince.delete(consultId);
    return;
  }
  if (delivering.has(notice.agentId)) return;
  const findChat = notice.outlivesSession ? agentChatOfSession : chatForSession;
  const chat = findChat(notice.agentId);
  if (chat) return deliverToChat(service, consultId, chat, notice);
  const snapshot = getAgentPromptSnapshot(notice.agentId);
  if (!snapshot) {
    // The renderer saw the session alive, so no terminal here means it ended.
    if (!notice.outlivesSession) service.setNotice(consultId, 'dropped');
    readySince.delete(consultId);
    return;
  }
  if (!getAgentPromptReadiness(snapshot.text).ready || getAgentInputBlocker(notice.agentId)) {
    readySince.delete(consultId);
    return;
  }
  const streak = readySince.get(consultId);
  if (!streak || now - streak.seen > MAX_POLL_GAP_MS) {
    readySince.set(consultId, { since: now, seen: now });
    return;
  }
  streak.seen = now;
  if (now - streak.since < READY_FOR_MS) return;
  readySince.delete(consultId);
  delivering.add(notice.agentId);
  try {
    const assertCurrent = () => {
      if (!service.pendingNotice(consultId)) throw new Error('Consult notice was withdrawn');
    };
    const written = await writeAgentPrompt(notice.agentId, notice.text, assertCurrent, () =>
      service.setNotice(consultId, 'delivered'),
    );
    if (written) service.setNotice(consultId, 'delivered');
  } catch (error) {
    service.setNotice(consultId, 'failed');
    logWarn('consult', 'Consult notice delivery failed', { consultId, err: String(error) });
  } finally {
    delivering.delete(notice.agentId);
  }
}

/** A chat takes the notice as a message once idle; its idle state needs no settling time. */
async function deliverToChat(
  service: ConsultService,
  consultId: string,
  chat: AgentChat,
  notice: { agentId: string; text: string },
): Promise<void> {
  if (!chatAcceptsPrompt(chat)) return;
  delivering.add(notice.agentId);
  try {
    await chat.send(notice.text);
    service.setNotice(consultId, 'delivered');
  } catch (error) {
    // The chat may have started the turn before failing; never send it twice.
    service.setNotice(consultId, 'failed');
    logWarn('consult', 'Consult notice delivery to Chat failed', {
      consultId,
      err: String(error),
    });
  } finally {
    delivering.delete(notice.agentId);
  }
}
