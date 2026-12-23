// Replies typed on the project page's Threads rows and not sent yet. Per agent and outside
// the rows, which a change of group or tab builds anew; whoever closes a task without asking
// looks here first.

import { createStore } from 'solid-js/store';
import type { Draft } from './prompt-answer';

const [drafts, setDrafts] = createStore<Record<string, string>>({});

export const replyDraft = (agentId: string): Draft => ({
  text: () => drafts[agentId] ?? '',
  setText: (text) => setDrafts(agentId, text),
});

export function hasUnsentReply(agentId: string): boolean {
  return !!drafts[agentId]?.trim();
}
