import './chat.css';
import { For } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { agentChatProvider } from '../../store/agent-chat';
import { store } from '../../store/core';
import { focusRequestCard, RequestCard, type RespondToRequest } from './RequestCard';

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
