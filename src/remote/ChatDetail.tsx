import { Show, createSignal, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import type { RemoteChatAction } from '../../electron/remote/protocol';
import { isImagePath } from '../../electron/shared/image-file';
import { terminalLinkFilePath } from '../lib/terminalLinks';
import { ChatView } from '../components/chat/ChatView';
import { readLocal, writeLocal } from './storage';
import { TaskHeader } from './TaskHeader';
import { TaskImageViewer } from './TaskImage';
import { agents, canControl, sendChatAction, status, viewOnly, watchChat } from './ws';

// The server caps a socket message at 64 KiB and drops the connection past it;
// leave room for the rest of the envelope.
const MAX_MESSAGE_BYTES = 60_000;
// Unsent composer state (images, queued follow-ups) per chat, kept across visits
// for this page's lifetime. One scope per agent, as the desktop keeps one per task:
// ChatView tells conversations apart by thread id, which a new chat does not have
// yet, so a shared scope would hand one task's queued message to another.
const composerMemories = new Map<string, object>();
function composerMemory(agentId: string): object {
  let scope = composerMemories.get(agentId);
  if (!scope) composerMemories.set(agentId, (scope = {}));
  return scope;
}

/**
 * Links in the transcript: only images open on a phone (ChatView handles those
 * first), and a web page must not replace this app, whose route lives in the URL hash.
 */
function handleLink(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  const href = link?.getAttribute('href');
  if (!href || event.defaultPrevented) return;
  // In-page links, worktree file links among them, would change the route.
  if (href.startsWith('#')) {
    event.preventDefault();
    return;
  }
  if (!/^https?:/i.test(href)) return;
  event.preventDefault();
  window.open(href, '_blank', 'noopener,noreferrer');
}

/** A task whose agent runs in the desktop's built-in chat. */
export function ChatDetail(props: {
  agentId: string;
  taskName: string;
  onBack: () => void;
  onNeedsPairing: () => void;
}) {
  // eslint-disable-next-line solid/reactivity -- the screen is keyed on its agent
  const draftKey = `chat:${props.agentId}`;
  // Frames are reconciled by item id, as on the desktop, so only changed messages re-render.
  const [chat, setChat] = createStore<{ state?: AgentChatState }>({});
  const [draft, setDraft] = createSignal(readLocal(draftKey));
  // Kept on the phone: the desktop setting does not reach it.
  const [showToolCalls, setShowToolCalls] = createSignal(readLocal('chat-tool-calls') === 'on');
  // eslint-disable-next-line solid/reactivity -- the screen is keyed on its agent
  onCleanup(watchChat(props.agentId, (next) => setChat('state', reconcile(next))));
  const agent = () => agents().find((candidate) => candidate.agentId === props.agentId);
  const agentName = () => agent()?.agentName || 'the agent';
  // Screenshots and generated images the agent links to; other files stay on the computer.
  const [viewedImage, setViewedImage] = createSignal<string>();
  const canOpenFile = (link: string) => isImagePath(terminalLinkFilePath(link));
  const openFile = (link: string) => {
    if (canOpenFile(link)) setViewedImage(terminalLinkFilePath(link));
  };
  const act = (action: RemoteChatAction, params?: Record<string, unknown>) =>
    sendChatAction(props.agentId, action, params);

  return (
    <div class="mobile-screen">
      <TaskHeader
        agentId={props.agentId}
        taskName={props.taskName}
        onBack={props.onBack}
        onNeedsPairing={props.onNeedsPairing}
      />
      {/* The desktop shows these, and its Reconnect, around the chat view rather than in it. */}
      <Show when={chat.state?.status === 'closed'}>
        <div class="mobile-banner info" role="status">
          This chat has stopped. Reconnect it on your computer to continue.
        </div>
      </Show>
      <Show when={chat.state?.error}>
        {(error) => (
          <div class="mobile-banner mobile-chat-error" role="alert">
            {error()}
          </div>
        )}
      </Show>
      <div class="mobile-chat" onClick={handleLink}>
        <Show
          when={chat.state}
          fallback={
            <p class="mobile-empty" role="status">
              Loading the conversation…
            </p>
          }
        >
          {(current) => (
            <ChatView
              agentName={agentName()}
              state={current()}
              draft={draft()}
              disabled={!canControl() || status() !== 'connected'}
              active
              memoryScope={composerMemory(props.agentId)}
              quiet={!showToolCalls()}
              onQuiet={(quiet) => {
                setShowToolCalls(!quiet);
                writeLocal('chat-tool-calls', quiet ? '' : 'on');
              }}
              onSelectModel={(model, reasoningEffort) =>
                act('selectModel', { model, reasoningEffort })
              }
              onReloadModels={() => act('models')}
              onDraft={(text) => {
                setDraft(text);
                writeLocal(draftKey, text);
              }}
              onSend={(text, images) => {
                if (images.length)
                  return Promise.reject(
                    new Error('Images can only be attached on your computer for now.'),
                  );
                if (new TextEncoder().encode(JSON.stringify(text)).length > MAX_MESSAGE_BYTES)
                  return Promise.reject(
                    new Error('This message is too long to send from a phone.'),
                  );
                return act('send', { text });
              }}
              onStop={() => act('interrupt')}
              onRespond={(request, reply) => act('respond', { requestId: request.id, ...reply })}
              onEnableReplies={viewOnly() ? props.onNeedsPairing : undefined}
              onActions={() => {}}
              onOpenFile={openFile}
              canOpenFile={canOpenFile}
              empty={
                viewOnly()
                  ? {
                      title: 'No messages yet',
                      text: 'Messages show here once the conversation starts.',
                    }
                  : {
                      title: 'What would you like to work on?',
                      text: 'Describe a change or ask about the code.',
                    }
              }
            />
          )}
        </Show>
      </div>
      <Show when={agent()?.taskId && viewedImage()}>
        {(path) => (
          <TaskImageViewer
            taskId={agent()?.taskId ?? ''}
            path={path()}
            onClose={() => setViewedImage(undefined)}
          />
        )}
      </Show>
    </div>
  );
}
