// Fresh Project chat with a handover note: before the restart, the old session
// is asked to write down what only its conversation holds (open commitments,
// the user's instructions in chat), and its reply goes into the new brief. The
// reply is read from the agent's Stop hook report, not scraped from the
// terminal. Bounded by a timeout and skippable; anything that prevents the note
// falls back to a plain fresh start, said in a notice.

import { createEffect, createRoot, createSignal } from 'solid-js';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { HANDOVER_PROMPT } from '../lib/project-chat-fresh';
import { errMessage, warn } from '../lib/log';
import { getAgentHookStatus } from './agentHookStatus';
import { store } from './core';
import { freshProjectChatBlocker, startFreshProjectChat } from './project-chat-fresh';
import { projectChatEnding } from './project-chat-host';
import { holdProjectChatOutbox, projectChatBlocker } from './project-chat-send';
import { sendPrompt } from './tasks';

/** How long the old session may take to write its note before the start goes ahead without it. */
export const HANDOVER_TIMEOUT_MS = 90_000;

/** How a fresh start went: refused (nothing changed), or started, with why it went without a note. */
export interface FreshOutcome {
  refused: string | null;
  withoutNote?: string;
}

// The note, a skip, or why it could not be had.
type Wait = { note: string } | { skipped: true } | { failed: string };

const [writing, setWriting] = createSignal<ReadonlySet<string>>(new Set());
const skips = new Map<string, () => void>();

/** Whether the project's Project chat is writing its handover note now. */
export function writingHandover(projectId: string): boolean {
  return writing().has(projectId);
}

/** Starts fresh at once, without the note being written. */
export function skipHandover(projectId: string): void {
  skips.get(projectId)?.();
}

function setWritingFor(projectId: string, on: boolean): void {
  setWriting((current) => {
    const next = new Set(current);
    if (on) next.add(projectId);
    else next.delete(projectId);
    return next;
  });
}

/** Why the old session cannot be asked for a note, or null. */
function noteBlocker(agentId: string, projectId: string): string | null {
  const busy = projectChatBlocker(projectId);
  if (busy) return busy;
  // No hook report yet means none will carry its reply either.
  if (!getAgentHookStatus(agentId)) return 'Project chat cannot report its reply';
  return null;
}

/** Resolves once the turn the note prompt starts ends, the session exits, or the wait is cut short. */
function awaitNote(projectId: string, taskId: string, agentId: string): Promise<Wait> {
  return new Promise((resolve) => {
    const sentAt = Date.now();
    const generation = store.agents[agentId]?.generation;
    let done = false;
    // Cut short, the restart still waits for the prompt to finish typing, so none
    // of it lands in the session started next.
    let sent: Promise<void> = Promise.resolve();
    let dispose = (): void => {};
    const settle = (wait: Wait): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      dispose();
      void sent.then(() => resolve(wait));
    };
    const timer = setTimeout(
      () => settle({ failed: 'Project chat took too long to write a handover note' }),
      HANDOVER_TIMEOUT_MS,
    );
    skips.set(projectId, () => settle({ skipped: true }));
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      createEffect(() => {
        const agent = store.agents[agentId];
        if (agent?.status !== 'running' || agent.generation !== generation)
          return settle({ failed: 'Project chat stopped' });
        const hook = getAgentHookStatus(agentId);
        // The lead's own turn end after the prompt, not an earlier one or a sub-agent's.
        if (!hook || hook.state !== 'done' || hook.subagentId || hook.updatedAt <= sentAt) return;
        if (hook.event === 'StopFailure') return settle({ failed: 'Project chat’s turn failed' });
        if (hook.event === 'Interrupt') return settle({ failed: 'Project chat was interrupted' });
        if (hook.event !== 'Stop') return;
        const note = hook.lastAssistantMessage?.trim();
        settle(note ? { note } : { failed: 'Project chat’s reply could not be read' });
      });
    });
    if (done) return;
    sent = sendPrompt(taskId, agentId, HANDOVER_PROMPT, { appPrompt: true }).catch(
      (error: unknown) => {
        warn('project-chat', 'Could not ask Project chat for a handover note', {
          projectId,
          error: errMessage(error),
        });
        settle({ failed: 'Project chat could not be asked for a handover note' });
      },
    );
  });
}

/**
 * Fresh Project chat, asking the old session for a handover note first when
 * it is running and idle. Refuses as `startFreshProjectChat` does; any other
 * reason the note is missing still starts fresh, and is returned.
 */
export async function startFreshProjectChatWithHandover(projectId: string): Promise<FreshOutcome> {
  if (skips.has(projectId)) return { refused: 'A handover note is being written.' };
  const blocked = freshProjectChatBlocker(projectId);
  if (blocked) return { refused: blocked };
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId]?.agentIds[0] ?? '';
  const why = noteBlocker(agentId, projectId);
  if (why) return startedOrRefused(projectId, undefined, why);
  const release = holdProjectChatOutbox(projectId);
  setWritingFor(projectId, true);
  let wait: Wait;
  try {
    wait = await awaitNote(projectId, taskId, agentId);
  } finally {
    skips.delete(projectId);
    setWritingFor(projectId, false);
    release();
  }
  // Unlinked meanwhile: the user no longer wants the chat, fresh or not.
  if (projectChatEnding(projectId) || !store.tasks[taskId]) return { refused: null };
  if ('note' in wait) return startedOrRefused(projectId, wait.note);
  return startedOrRefused(projectId, undefined, 'failed' in wait ? wait.failed : undefined);
}

function startedOrRefused(projectId: string, note?: string, withoutNote?: string): FreshOutcome {
  const refused = startFreshProjectChat(projectId, note);
  if (refused) return { refused };
  return { refused: null, ...(withoutNote && { withoutNote }) };
}
