// A streaming reply changes one message every few dozen milliseconds. Sending the
// whole conversation each time made a long chat's cost grow with its length; a
// patch carries the changed messages and the item order instead.

import type { AgentChatState, ChatItem } from './agent-chat-types.js';

/** What changed since the last full state: everything but the items, plus changed items. */
export interface ChatStatePatch {
  patch: true;
  state: Omit<AgentChatState, 'items'>;
  /** Items added or replaced since the last state or patch. */
  items: ChatItem[];
  /** Every item's id in order, so the receiver can place new items. */
  itemIds: string[];
}

export type ChatStateMessage = AgentChatState | ChatStatePatch;

export function isChatStatePatch(message: ChatStateMessage): message is ChatStatePatch {
  return 'patch' in message && message.patch === true;
}

/** The patch for `state` after the items with these ids changed. */
export function chatStatePatch(
  state: AgentChatState,
  changed: ReadonlySet<string>,
): ChatStatePatch {
  const { items, ...rest } = state;
  return {
    patch: true,
    state: rest,
    items: items.filter((item) => changed.has(item.id)),
    itemIds: items.map((item) => item.id),
  };
}

/**
 * The full state a patch describes on top of `current`. Undefined when `current`
 * lacks an item the patch keeps, such as after the receiver reset: the sender's
 * next full state repairs it. Unchanged items keep their identity.
 */
export function applyChatStatePatch(
  current: AgentChatState | undefined,
  patch: ChatStatePatch,
): AgentChatState | undefined {
  if (!current) return undefined;
  const byId = new Map(current.items.map((item) => [item.id, item]));
  for (const item of patch.items) byId.set(item.id, item);
  const items: ChatItem[] = [];
  for (const id of patch.itemIds) {
    const item = byId.get(id);
    if (!item) return undefined;
    items.push(item);
  }
  return { ...patch.state, items };
}
