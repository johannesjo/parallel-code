// Replies being typed or on their way to an agent. Those of the project page's Open tasks rows are
// kept per agent and outside the rows, which a change of group or tab builds anew; whoever
// closes a task without asking looks here first.

import { createSignal } from 'solid-js';

/** A reply being typed, and how sending it goes. */
export function createDraft() {
  const [text, setText] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  return { text, setText, busy, setBusy, error, setError };
}

export type Draft = ReturnType<typeof createDraft>;

const drafts = new Map<string, Draft>();

export function replyDraft(agentId: string): Draft {
  const draft = drafts.get(agentId) ?? createDraft();
  drafts.set(agentId, draft);
  return draft;
}

export function hasUnsentReply(agentId: string): boolean {
  return !!replyDraft(agentId).text().trim();
}
