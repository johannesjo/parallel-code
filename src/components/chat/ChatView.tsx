import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  mergeProps,
  on,
  onCleanup,
  onMount,
} from 'solid-js';
import type {
  AgentChatState,
  ChatImage,
  ChatItem,
  ChatPermissionMode,
} from '../../../electron/shared/agent-chat-types';
import type { ChatThread } from './ActivityGroup';
import { ChatScroll, type ChatScrollControls } from './ChatScroll';
import { Composer, type ChatHistoryEntry } from './Composer';
import { ChatStatus } from './Progress';
import { createComposer, type HostQueue, type SavedQueue } from './composer-state';
import { composerMemoryFor } from './composer-memory';
import { containSelection } from './contain-selection';
import { enableCopyOnSelect } from './copy-on-select';
import { ChatFilesContext, linkedFile } from './chat-markdown';
import type { ChatFiles } from '../../lib/chat-file-lookup';
import { errMessage } from '../../lib/log';
import { focusRequestCard, writtenAnswer, type RespondToRequest } from './RequestCard';
import type { LinkedImageSource } from './LinkedImages';
import { Transcript, type ChatEmptyState } from './Transcript';
import { TranscriptSearch } from './TranscriptSearch';
import { SideQuestionPanel, createSideQuestions, type AskSideQuestion } from './SideQuestions';
import { DiffIcon } from '../icons';
import './chat.css';

export interface ChatActions {
  focus: () => void;
  /** Gives the keyboard to the clicked request, or else to the one with a half-written
   *  answer or the first; false when there is none, or when the composer holds
   *  an unsent message, since Enter there means "send my message". */
  focusRequest: (clicked?: Element | null) => boolean;
  send: () => Promise<void>;
}

export interface ChatProps {
  agentName: string;
  state: AgentChatState;
  draft: string;
  disabled: boolean;
  /** This chat's panel is the one the user is working in; only it may claim focus. */
  active: boolean;
  /** Mounted where nobody sees it: a response that streams meanwhile is rendered once the
   *  chat is back on screen. Omitted where a chat is only mounted while it shows. */
  offScreen?: boolean;
  /** Composer memory outlives this view for as long as this object does. */
  memoryScope: object;
  onSelectModel: (model: string, reasoningEffort?: string) => Promise<void>;
  onReloadModels: () => Promise<void>;
  onDraft: (text: string) => void;
  /** Input the host cannot see in the draft text, including queued messages. */
  onComposerBusy?: (busy: boolean) => void;
  /** The user sent a prompt or command, which may still wait in the queue before `onSend`. */
  onSubmit?: () => void;
  onSend: (text: string, images: ChatImage[]) => Promise<void>;
  /** Set where messages wait with the host rather than in the composer. */
  hostQueue?: HostQueue;
  /** Set where the app saves what waits and sends it by itself. */
  savedQueue?: SavedQueue;
  /** Runs a `!` draft as a shell command; omitted where the agent cannot record one. */
  onShell?: (command: string) => Promise<void>;
  /** Answers `/btw` questions in a side panel; omitted where the agent cannot. */
  onSideQuestion?: AskSideQuestion;
  onStop: () => Promise<void>;
  onRespond: RespondToRequest;
  /** Set where the reader may only watch: requests then offer this instead of answers. */
  onEnableReplies?: () => void;
  onActions: (actions: ChatActions) => void;
  onReview?: (path?: string) => void;
  onOpenFile?: (path: string) => void;
  /** Which files `onOpenFile` can open; omitted where it opens any. */
  canOpenFile?: (path: string) => boolean;
  /** Finds files named relative to the worktree, so they link; omitted on the phone. */
  files?: ChatFiles;
  /** Shows the image files answers link to as thumbnails; omitted on the phone, where
   *  each would download in full. */
  linkedImages?: LinkedImageSource;
  onOpenTour?: () => void;
  /** Links the tasks the agent started where it started them; omitted on the phone. */
  threadsIn?: (items: readonly ChatItem[]) => ChatThread[];
  /** Shows what the agent says and what its tool calls produced; see ActivityActions. */
  quiet?: boolean;
  /** Lets the reader switch `quiet` from the More menu; the host keeps the choice. */
  onQuiet?: (quiet: boolean) => void;
  onListFiles?: () => Promise<string[]>;
  /** Path to reference for a dropped file — worktree-relative when inside it — or
   *  undefined when it has no path on disk, such as an image dragged from a browser. */
  dropPathFor?: (file: File) => string | undefined;
  permissionMode?: string;
  permissionsDisabled?: boolean;
  onPermissionMode?: (mode: ChatPermissionMode) => Promise<void>;
  /** Drop the search and review buttons; Ctrl/Cmd+F still opens the search. */
  hideToolbar?: boolean;
  /** Offered beside the context meter when the host can start a fresh conversation. */
  onNewChat?: () => void;
  /** Earlier conversations offered in the same menu as New chat. */
  history?: ChatHistoryEntry[];
  /** Replaces the default invitation shown before the first message. */
  empty?: ChatEmptyState;
  /** Offers the host a place for its own cards, between the conversation and the prompt box;
   *  undefined once it is gone. Omitted on the phone. */
  onCardsPlace?: (place: HTMLElement | undefined) => void;
}

function Conversation(props: { chat: ChatProps; threadId: string }) {
  // A keyed Show mounts one Conversation per thread, so both props are fixed here.
  // eslint-disable-next-line solid/reactivity -- see above
  const chat = props.chat;
  const side = createSideQuestions(() => chat.onSideQuestion);
  let scroll: ChatScrollControls | undefined;
  const toLatest = () => scroll?.toLatest();
  const composerInput = mergeProps(chat, {
    get onAside() {
      return chat.onSideQuestion ? (question: string) => void side.ask(question) : undefined;
    },
    onSubmit: () => {
      chat.onSubmit?.();
      // Here, as what waits with the app also goes while the user reads further up.
      if (chat.savedQueue) toLatest();
    },
  });
  const composer = createComposer(
    composerInput,
    // eslint-disable-next-line solid/reactivity -- see above
    composerMemoryFor(chat.memoryScope, chat.agentName, props.threadId),
  );
  onMount(() => {
    const report = chat.onComposerBusy;
    if (!report) return;
    const busy = createMemo(
      () =>
        !!(
          composer.images().length ||
          composer.files().length ||
          composer.readingImages() ||
          composer.stopping() ||
          // What the app queues is not unsent input: it knows of that itself.
          (!chat.savedQueue && (composer.queue().length || composer.sending()))
        ),
    );
    createEffect(on(busy, report));
    onCleanup(() => {
      if (busy()) report(false);
    });
  });
  let root: HTMLDivElement | undefined;
  let textarea: HTMLTextAreaElement | undefined;
  let build: ((id: string) => void) | undefined;
  let openSearch: (() => void) | undefined;
  const [searched, setSearched] = createSignal(false);
  const focus = () => textarea?.focus();
  // Whoever sends a message wants to see it land and the answer arrive.
  createEffect(on(composer.pendingMessage, (sent) => sent && !chat.savedQueue && toLatest()));
  // A message queued mid-turn is a send too; the queue only grows by the user's hand.
  createEffect(
    on(
      () => composer.queue().length,
      (length, previous) => previous !== undefined && length > previous && toLatest(),
    ),
  );
  // One for the host's queue may show in neither place until the agent has it.
  createEffect(
    on(
      () => !!chat.hostQueue && composer.sending(),
      (handing) => handing && toLatest(),
    ),
  );
  // Reloaded commands are never running, so only one the user starts scrolls the log.
  createEffect(
    on(
      () =>
        chat.state.items.some(
          (item) => item.kind === 'shell' && item.activity?.status === 'running',
        ),
      (running) => running && toLatest(),
    ),
  );
  const pendingRequest = () => {
    const cards = [...(root?.querySelectorAll('.chat-request') ?? [])];
    return cards.find(writtenAnswer) ?? cards[0];
  };
  onMount(() =>
    chat.onActions({
      focus,
      // Attachments can be the whole message and a shell draft can hide its `!`.
      focusRequest: (clicked) =>
        !textarea?.value.trim() &&
        !composer.images().length &&
        !composer.files().length &&
        !composer.shellMode() &&
        focusRequestCard(clicked ?? pendingRequest()),
      send: () => composer.send(),
    }),
  );
  function jump(id: string) {
    build?.(id);
    const element = Array.from(root?.querySelectorAll<HTMLElement>('[data-chat-id]') ?? []).find(
      (element) => element.dataset.chatId === id,
    );
    if (!element) return;
    // Opening the match grows the log; following would snap back to the bottom.
    scroll?.hold();
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement)
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
    element.querySelectorAll('details').forEach((details) => (details.open = true));
    element.scrollIntoView({ block: 'center' });
    element.tabIndex = -1;
    element.focus({ preventScroll: true });
    // Left focusable, the message would take the keyboard on every later click on its text.
    element.addEventListener('pointerdown', () => element.removeAttribute('tabindex'), {
      once: true,
    });
  }
  function findShortcut(event: KeyboardEvent) {
    const mod = event.metaKey || event.ctrlKey;
    if (!mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'f') return;
    event.preventDefault();
    openSearch?.();
  }
  const search = (floating: boolean) => (
    <TranscriptSearch
      items={chat.state.items}
      onJump={jump}
      floating={floating}
      onControls={(open) => (openSearch = open)}
      // A match can be anywhere, so the earlier entries get ready while the reader types.
      onOpen={() => setSearched(true)}
      onClose={focus}
    />
  );
  function openLink(event: MouseEvent) {
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    const href = link?.getAttribute('href');
    if (!chat.onOpenFile || !href) return;
    try {
      const file = linkedFile(href);
      if (file === undefined) return;
      event.preventDefault();
      chat.onOpenFile(file);
    } catch (error) {
      event.preventDefault();
      composer.setError(errMessage(error));
    }
  }
  function offerCardsPlace(place: HTMLElement) {
    const offer = chat.onCardsPlace;
    if (!offer) return;
    offer(place);
    // A request may need the whole chat, which leaves the cards no height until it is
    // answered: meanwhile Tab must not reach buttons nobody can see.
    const room = new ResizeObserver(() => (place.inert = place.clientHeight === 0));
    room.observe(place);
    onCleanup(() => {
      room.disconnect();
      offer(undefined);
    });
  }
  return (
    // Answers in the side panel link to files too.
    <div class="chat-body" onClick={openLink}>
      <div ref={root} class="chat-conversation" onKeyDown={findShortcut}>
        <Show when={!chat.hideToolbar} fallback={search(true)}>
          <div class="chat-toolbar">
            {search(false)}
            <Show when={chat.onReview}>
              <button class="btn-with-icon" onClick={() => chat.onReview?.()}>
                <DiffIcon size={12} />
                Review changes ↗
              </button>
            </Show>
          </div>
        </Show>
        <div class="chat-log">
          <ChatScroll
            onControls={(controls) => (scroll = controls)}
            onHome={() => chat.state.items.length && build?.(chat.state.items[0].id)}
          >
            <Transcript
              state={chat.state}
              addAbove={(change) => scroll?.addAbove(change) ?? false}
              readingBack={searched() || scroll?.atLatest() === false}
              onBuild={(entry) => (build = entry)}
              pending={composer.pendingMessage()}
              onReview={chat.onReview}
              onOpenFile={chat.onOpenFile}
              canOpenFile={chat.canOpenFile}
              linkedImages={chat.linkedImages}
              offScreen={chat.offScreen}
              onOpenTour={chat.onOpenTour}
              threadsIn={chat.threadsIn}
              quiet={chat.quiet}
              empty={chat.empty}
            />
          </ChatScroll>
          <ChatStatus state={chat.state} />
          <div ref={offerCardsPlace} class="chat-cards" />
        </div>
        <Composer
          composer={composer}
          agentName={chat.agentName}
          state={chat.state}
          draft={chat.draft}
          disabled={chat.disabled}
          active={chat.active}
          hostQueue={chat.hostQueue}
          savedQueue={chat.savedQueue}
          onDraft={chat.onDraft}
          onRespond={chat.onRespond}
          onEnableReplies={chat.onEnableReplies}
          onOpenFile={chat.onOpenFile}
          canOpenFile={chat.canOpenFile}
          onSelectModel={chat.onSelectModel}
          onReloadModels={chat.onReloadModels}
          onListFiles={chat.onListFiles}
          permissionMode={chat.permissionMode}
          permissionsDisabled={chat.permissionsDisabled}
          onPermissionMode={chat.onPermissionMode}
          onNewChat={chat.onNewChat}
          quiet={chat.quiet}
          onQuiet={chat.onQuiet}
          history={chat.history}
          onSearch={chat.hideToolbar ? () => openSearch?.() : undefined}
          textarea={(element) => (textarea = element)}
          focus={focus}
        />
      </div>
      <SideQuestionPanel
        side={side}
        onClose={() => {
          side.close();
          focus();
        }}
      />
    </div>
  );
}

/**
 * The built-in chat for Codex and Claude. Each conversation gets a fresh
 * composer; switching threads restores what was left unsent in that one.
 */
export function ChatView(props: ChatProps) {
  let root: HTMLDivElement | undefined;
  onMount(() => {
    if (!root) return;
    onCleanup(containSelection(root));
    onCleanup(enableCopyOnSelect(root));
  });
  // Keyed on the thread alone, so frames within one conversation never remount it.
  const thread = createMemo(() => ({ id: props.state.threadId ?? '' }), undefined, {
    equals: (a, b) => a.id === b.id,
  });
  return (
    <div ref={root} class="chat-ui">
      {/* The host makes one lookup per chat view, so a fixed value is enough. */}
      {/* eslint-disable-next-line solid/reactivity -- see above */}
      <ChatFilesContext.Provider value={props.files}>
        <Show when={thread()} keyed>
          {(current) => <Conversation chat={props} threadId={current.id} />}
        </Show>
      </ChatFilesContext.Provider>
    </div>
  );
}
