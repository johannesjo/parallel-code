import './chat.css';
import { createEffect, createRoot, For } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import type { ChatRequest } from '../../../electron/shared/agent-chat-types';
import { invoke } from '../../lib/ipc';
import { agentChatProvider } from '../../store/agent-chat';
import { store } from '../../store/core';
import {
  createRequestDraft,
  focusRequestCard,
  RequestCard,
  type RequestDraft,
  type RespondToRequest,
} from './RequestCard';

const drafts = new Map<string, RequestDraft>();

/**
 * What is typed into a request. It outlives the card, which a change of tab or row builds
 * anew, but not the request: it may be a secret.
 */
function requestDraft(agentId: string, id: ChatRequest['id']): RequestDraft {
  const key = JSON.stringify([agentId, id]);
  const kept = drafts.get(key);
  if (kept) return kept;
  const draft = createRequestDraft();
  drafts.set(key, draft);
  createRoot((dispose) =>
    createEffect(() => {
      if (store.agents[agentId]?.chatState?.requests.some((request) => request.id === id)) return;
      drafts.delete(key);
      dispose();
    }),
  );
  return draft;
}

/**
 * There is no message field here, so text typed on a button goes to its question's own field, or
 * to an approval's "what to do instead". On Submit it goes nowhere: it would replace an answer.
 */
function focusFieldHere(): void {
  const button = document.activeElement;
  const field =
    button?.closest('.chat-request-question')?.querySelector('input') ??
    button?.closest('.chat-request')?.querySelector<HTMLInputElement>('.chat-request-instead');
  field?.focus();
}

/** A chat agent's pending requests outside its chat, answered as in it. */
export function ChatRequests(props: { agentId: string; autoFocus: boolean }) {
  let list: HTMLDivElement | undefined;
  const respond: RespondToRequest = (request, reply) =>
    invoke(IPC.AgentChat, {
      action: 'respond',
      agentId: props.agentId,
      requestId: request.id,
      ...reply,
    });
  return (
    <div ref={list} class="chat-requests chat-requests-apart">
      <For each={store.agents[props.agentId]?.chatState?.requests ?? []}>
        {(request) => (
          <RequestCard
            agentName={agentChatProvider(props.agentId) === 'claude' ? 'Claude' : 'Codex'}
            request={request}
            draft={requestDraft(props.agentId, request.id)}
            respond={respond}
            autoFocus={props.autoFocus}
            onResolved={() => focusRequestCard(list?.querySelector('.chat-request'))}
            onTyping={focusFieldHere}
          />
        )}
      </For>
    </div>
  );
}
