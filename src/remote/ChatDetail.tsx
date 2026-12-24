import { Show, createSignal, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { AgentChatState, ChatImage } from '../../electron/shared/agent-chat-types';
import {
  MAX_PROJECT_CHAT_MESSAGE_CHARS,
  type RemoteChatAction,
} from '../../electron/remote/protocol';
import { isImagePath } from '../../electron/shared/image-file';
import { projectChatInvitation } from '../lib/project-chat';
import { terminalLinkFilePath } from '../lib/terminalLinks';
import { ChatView } from '../components/chat/ChatView';
import { ApiError, sendProjectChatMessage } from './api';
import { messagesWait } from './attention';
import { clearPairedToken } from './auth';
import { ProjectThreads } from './ProjectThreads';
import { projectChatDraftKey, readLocal, writeLocal } from './storage';
import { TaskHeader } from './TaskHeader';
import { TaskImageViewer } from './TaskImage';
import { agents, canControl, sendChatAction, status, viewOnly, watchChat } from './ws';

// The server caps a socket message at 64 KiB and drops the connection past it;
// leave room for the rest of the envelope.
const MAX_MESSAGE_BYTES = 60_000;
const NO_IMAGES = 'Images can only be attached on your computer for now.';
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
  /**
   * Set for a project's Project chat. Messages then follow the desktop's rules
   * for it, so they can be sent at any time and wait there when they have to.
   */
  projectChat?: string;
  onBack: () => void;
  onNeedsPairing: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  // eslint-disable-next-line solid/reactivity -- the screen is keyed on its agent
  const projectId = props.projectChat;
  // eslint-disable-next-line solid/reactivity -- the screen is keyed on its agent
  const draftKey = projectId ? projectChatDraftKey(projectId) : `chat:${props.agentId}`;
  // Frames are reconciled by item id, as on the desktop, so only changed messages re-render.
  const [chat, setChat] = createStore<{ state?: AgentChatState }>({});
  const [draft, setDraft] = createSignal(readLocal(draftKey));
  // Kept on the phone: the desktop setting does not reach it.
  const [showToolCalls, setShowToolCalls] = createSignal(readLocal('chat-tool-calls') === 'on');
  // eslint-disable-next-line solid/reactivity -- the screen is keyed on its agent
  onCleanup(watchChat(props.agentId, (next) => setChat('state', reconcile(next))));
  const agent = () => agents().find((candidate) => candidate.agentId === props.agentId);
  const agentName = () => (projectId ? 'Project chat' : agent()?.agentName || 'the agent');
  // Screenshots and generated images the agent links to; other files stay on the computer.
  const [viewedImage, setViewedImage] = createSignal<string>();
  const canOpenFile = (link: string) => isImagePath(terminalLinkFilePath(link));
  const openFile = (link: string) => {
    if (canOpenFile(link)) setViewedImage(terminalLinkFilePath(link));
  };
  const act = (action: RemoteChatAction, params?: Record<string, unknown>) =>
    sendChatAction(props.agentId, action, params);

  let disposed = false;
  onCleanup(() => (disposed = true));
  async function sendToProjectChat(project: string, text: string, images: ChatImage[]) {
    if (images.length) throw new Error(NO_IMAGES);
    if (text.length > MAX_PROJECT_CHAT_MESSAGE_CHARS)
      throw new Error(
        `Project chat takes up to ${MAX_PROJECT_CHAT_MESSAGE_CHARS} characters at once from a phone. Send this in parts.`,
      );
    try {
      return (await sendProjectChatMessage(project, text)).status;
    } catch (err) {
      if (!disposed && err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearPairedToken();
        props.onNeedsPairing();
      }
      throw err;
    }
  }
  /** What waits for Project chat on the computer, and why. */
  const waiting = () => {
    const count = messagesWait(agent()?.waiting);
    const reason = agent()?.waitReason;
    return count && (reason ? `${count}. ${reason}` : `${count} for Project chat.`);
  };
  const hostQueue = projectId
    ? {
        add: (text: string, images: ChatImage[]) => sendToProjectChat(projectId, text, images),
        get waiting() {
          return waiting();
        },
      }
    : undefined;

  const beforeFirstMessage = () => {
    if (viewOnly())
      return { title: 'No messages yet', text: 'Messages show here once the conversation starts.' };
    if (projectId) return projectChatInvitation(agent()?.projectName ?? '');
    return {
      title: 'What would you like to work on?',
      text: 'Describe a change or ask about the code.',
    };
  };

  return (
    <div class="mobile-screen">
      <TaskHeader
        agentId={props.agentId}
        taskName={props.taskName}
        onBack={props.onBack}
        onNeedsPairing={props.onNeedsPairing}
      />
      <Show when={projectId ? agent()?.threads : undefined}>
        {(threads) => <ProjectThreads threads={threads()} onOpenTask={props.onOpenTask} />}
      </Show>
      {/* The desktop shows these, and its Reconnect, around the chat view rather than in it. */}
      <Show when={chat.state?.status === 'closed'}>
        <div class="mobile-banner info" role="status">
          {projectId
            ? 'This chat has stopped. Messages wait until it runs again on your computer.'
            : 'This chat has stopped. Reconnect it on your computer to continue.'}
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
              hostQueue={hostQueue}
              onSend={(text, images) => {
                if (images.length) return Promise.reject(new Error(NO_IMAGES));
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
              empty={beforeFirstMessage()}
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
