import { For, Show } from 'solid-js';
import type { AgentChatState, ChatPermissionMode } from '../../../electron/shared/agent-chat-types';
import { ChatContext } from './ChatContext';
import { ContextMeter } from './ContextMeter';
import { MoreMenu, type MoreMenuItem } from './MoreMenu';
import { mod } from '../../lib/platform';
import type { OwnMessage } from '../../lib/project-chat-outbox';
import { shellCommand } from '../../lib/shell-command';
import { MentionList, createFileMention } from './file-mention';
import { createInputHistory } from './input-history';
import { CommandList, createCommandComplete } from './command-complete';
import type { Composer as ComposerState, HostQueue, SavedQueue } from './composer-state';
import { ModelPicker, PermissionPicker } from './ModelPicker';
import { Progress } from './Progress';
import { BTW_COMMAND } from './SideQuestions';
import { RequestCard, ViewOnlyRequest, type RespondToRequest } from './RequestCard';
import { ArrowUpAltIcon, PencilIcon, SendIcon, StopSmallIcon, SyncIcon } from '../icons';

export interface ChatHistoryEntry {
  title: string;
  open: () => void;
}

export interface ComposerProps {
  composer: ComposerState;
  agentName: string;
  state: AgentChatState;
  draft: string;
  disabled: boolean;
  active: boolean;
  hostQueue?: HostQueue;
  savedQueue?: SavedQueue;
  onDraft: (text: string) => void;
  onRespond: RespondToRequest;
  onEnableReplies?: () => void;
  onOpenFile?: (path: string) => void;
  canOpenFile?: (path: string) => boolean;
  onSelectModel: (model: string, reasoningEffort?: string) => Promise<void>;
  onReloadModels: () => Promise<void>;
  onListFiles?: () => Promise<string[]>;
  permissionMode?: string;
  permissionsDisabled?: boolean;
  onPermissionMode?: (mode: ChatPermissionMode) => Promise<void>;
  onNewChat?: () => void;
  quiet?: boolean;
  onQuiet?: (quiet: boolean) => void;
  /** Earlier conversations the host can reopen, newest first. */
  history?: ChatHistoryEntry[];
  /** Set when search has no button of its own, so the menu offers it. */
  onSearch?: () => void;
  textarea: (element: HTMLTextAreaElement) => void;
  focus: () => void;
}

function QueuedEntry(props: {
  text: string;
  disabled?: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div>
      <span>{props.text}</span>
      <button class="btn-with-icon" disabled={props.disabled} onClick={() => props.onEdit()}>
        <PencilIcon size={12} />
        Edit
      </button>
      <button
        disabled={props.disabled}
        aria-label="Remove queued message"
        onClick={() => props.onRemove()}
      >
        ×
      </button>
    </div>
  );
}

function Queue(props: ComposerProps) {
  // eslint-disable-next-line solid/reactivity -- one composer per conversation, never replaced
  const c = props.composer;
  const paused = () => c.queuePaused() || !!props.state.error;
  return (
    <div class="chat-queue" aria-label="Queued messages">
      <div>
        {paused() ? 'Queue paused' : 'Sends when the agent finishes'} · {c.queue().length}
      </div>
      <For each={c.queue()}>
        {(entry) => (
          <QueuedEntry
            text={entry.text}
            disabled={c.sending()}
            onEdit={() => {
              if (c.editQueued(entry)) props.focus();
            }}
            onRemove={() => c.dequeue(entry)}
          />
        )}
      </For>
      <Show when={paused()}>
        <button class="btn-with-icon" disabled={!c.canTransmit()} onClick={() => c.retryQueue()}>
          <SyncIcon size={12} />
          Retry queued message
        </button>
      </Show>
    </div>
  );
}

/** What waits in the queue the app keeps: what goes by itself, then what the user sends on. */
function SavedQueueList(props: ComposerProps & { queue: SavedQueue }) {
  // eslint-disable-next-line solid/reactivity -- one composer per conversation, never replaced
  const c = props.composer;
  const isPaused = (entry: OwnMessage) => props.queue.stuck || !!entry.held;
  const paused = () => props.queue.messages.filter(isPaused);
  const waiting = () => props.queue.messages.filter((entry) => !isPaused(entry));
  const sends = () =>
    `Sends ${props.queue.together && waiting().length > 1 ? 'together ' : ''}when the agent ${
      props.state.status === 'working' ? 'finishes' : 'is ready'
    }`;
  const row = (entry: OwnMessage) => (
    <QueuedEntry
      text={entry.kind === 'phone' ? `From your phone: ${entry.text}` : entry.text}
      onEdit={() => {
        if (!c.reuse(entry.text, entry.kind === 'typed' ? entry.images : [])) return;
        props.queue.remove(entry.id);
        props.focus();
      }}
      onRemove={() => props.queue.remove(entry.id)}
    />
  );
  return (
    <div class="chat-queue" aria-label="Queued messages">
      <Show when={waiting().length}>
        <div>
          {sends()} · {waiting().length}
        </div>
        <For each={waiting()}>{row}</For>
      </Show>
      <Show when={paused().length}>
        <div>
          <span>Queue paused · {paused().length}</span>
          {/* Up here, as a long list scrolls and would hide it at its end. */}
          <button class="btn-with-icon" onClick={() => props.queue.sendOn()}>
            <SendIcon size={12} />
            {paused().length > 1 ? 'Send queued messages' : 'Send queued message'}
          </button>
        </div>
        <For each={paused()}>{row}</For>
      </Show>
    </div>
  );
}

/** Everything below the log: progress, queue, pending requests and the message box. */
export function Composer(props: ComposerProps) {
  // eslint-disable-next-line solid/reactivity -- one composer per conversation, never replaced
  const c = props.composer;
  const working = () => props.state.status === 'working';
  // Leaving the conversation mid-turn or mid-start would orphan the turn.
  const switchBlocked = () => props.disabled || c.turnTaken() || props.state.status === 'starting';
  const moreItems = (): MoreMenuItem[] => [
    ...(props.onNewChat
      ? [{ label: 'New chat', disabled: switchBlocked(), run: () => props.onNewChat?.() }]
      : []),
    ...(props.onSearch
      ? [{ label: 'Search conversation', hint: `${mod}+F`, run: () => props.onSearch?.() }]
      : []),
    ...(props.onQuiet
      ? [
          {
            label: 'Show tool calls',
            checked: !props.quiet,
            toggle: true,
            run: () => props.onQuiet?.(!props.quiet),
          },
        ]
      : []),
    ...(props.history ?? []).map((entry) => ({
      label: entry.title,
      group: 'Switch conversation',
      disabled: switchBlocked(),
      run: entry.open,
    })),
  ];
  /** After an answer, typing goes on in the message field. Not on a touch-only screen, where
   *  the focus would open the keyboard over the reply. */
  const focusAfterAnswer = () => {
    if (!window.matchMedia('(hover: none) and (pointer: coarse)').matches) props.focus();
  };
  // A terminal shows the `!` as its prompt, so the field holds only the command after it.
  const shellPrefix = () => (c.shellMode() ? props.draft.indexOf('!') + 1 : 0);
  const shown = () => props.draft.slice(shellPrefix());
  // Terse: task columns are narrow, and a cut-off hint reads as a glitch.
  // Shift+Enter for a new line is the chat convention, so it goes unsaid.
  const placeholderHints = () =>
    [
      props.onListFiles ? '@ files' : '',
      props.state.commands?.length
        ? props.state.commands.some((command) => command.prefix === '$')
          ? '$ skills'
          : '/ commands'
        : '',
      c.canRunShell() ? '! shell' : '',
    ].filter(Boolean);
  const placeholder = () => {
    if (props.onEnableReplies) return `Enable replies to message ${props.agentName}`;
    if (c.shellMode()) return 'Command to run in this worktree… Backspace to leave';
    // Same lead while working: the send button already says the message queues.
    const lead = `Message ${props.agentName}`;
    const hints = placeholderHints();
    return hints.length ? `${lead}… ${hints.join(' · ')}` : `${lead}…`;
  };
  const sendLabel = () =>
    c.sideMode()
      ? 'Ask side question'
      : c.shellMode()
        ? c.willQueue()
          ? 'Queue command'
          : 'Run command'
        : c.willQueue()
          ? 'Queue message'
          : 'Send message';
  const sendTitle = () => {
    if (!c.shellMode()) return `${sendLabel()} (Enter)`;
    const hint =
      props.agentName === 'Claude'
        ? 'Claude answers its output.'
        : 'Uses your local shell permissions.';
    return `${sendLabel()} in this worktree (Enter). ${hint}`;
  };
  const stopLabel = () =>
    props.state.items.some((item) => item.kind === 'shell' && item.activity?.status === 'running')
      ? 'Stop command'
      : 'Stop response';
  // A shell command leaves attachments for the next message, so only the command counts.
  const hasContent = () =>
    c.shellMode()
      ? !!shellCommand(props.draft)
      : !!props.draft.trim() || c.images().length > 0 || c.files().length > 0;
  const busy = () => c.sending() || c.readingImages() || c.stopping();
  // A message on its way to the host's queue that the log does not show.
  const handingOver = () =>
    (c.sending() && !c.pendingMessage()) || (c.queue().length > 0 && !c.queuePaused());
  const hostLine = () =>
    props.hostQueue && (props.hostQueue.waiting || (handingOver() ? 'Sending…' : ''));
  const error = () =>
    c.error() ||
    (props.savedQueue?.failure && `Not sent, trying again: ${props.savedQueue.failure}`);
  let textarea: HTMLTextAreaElement | undefined;
  const mention = createFileMention({
    textarea: () => textarea,
    draft: () => props.draft,
    onDraft: (text) => props.onDraft(text),
    files: () => c.files(),
    onFiles: (files) => c.setFiles(files),
    listFiles: () => props.onListFiles?.() ?? Promise.resolve([]),
  });
  const commands = createCommandComplete({
    commands: () =>
      c.canAsk()
        ? [BTW_COMMAND, ...(props.state.commands ?? []).filter((command) => command.name !== 'btw')]
        : props.state.commands,
    draft: () => props.draft,
    onDraft: (text) => props.onDraft(text),
  });
  const history = createInputHistory({
    entries: () =>
      props.state.items.flatMap((item) =>
        item.kind === 'user' && item.text.trim() ? item.text : [],
      ),
    draft: () => props.draft,
    onDraft: (text, recalled) => {
      if (recalled) commands.dismiss(text);
      props.onDraft(text);
    },
  });
  function onInput(event: InputEvent & { currentTarget: HTMLTextAreaElement }) {
    const field = event.currentTarget;
    const { value, selectionStart } = field;
    props.onDraft(c.shellMode() ? `!${value}` : value);
    // A typed `!` becomes the prompt; keep the caret on the text it was before.
    if (field.value !== value) {
      const caret = Math.max(0, selectionStart - (value.length - field.value.length));
      field.setSelectionRange(caret, caret);
    }
    // File references attach to the next message, not to a command.
    if (props.onListFiles && !c.shellMode()) mention.onInput(event);
  }
  /** Backspace before the command removes the `!`, as in a terminal agent. */
  function leaveShell(field: HTMLTextAreaElement): boolean {
    if (!c.shellMode() || field.selectionStart !== 0 || field.selectionEnd !== 0) return false;
    props.onDraft(field.value);
    return true;
  }
  return (
    <div class="chat-composer-dock">
      <Progress state={props.state} />
      <Show when={c.queue().length && (!props.hostQueue || c.queuePaused())}>
        <Queue {...props} />
      </Show>
      <Show when={props.savedQueue?.messages.length ? props.savedQueue : undefined}>
        {(queue) => <SavedQueueList {...props} queue={queue()} />}
      </Show>
      <Show when={hostLine()}>
        <div class="chat-queue" role="status">
          {hostLine()}
        </div>
      </Show>
      <Show when={props.state.requests.length}>
        <div class="chat-requests" aria-label="Pending requests">
          {/* Keyed by request, so a card keeps its half-typed answers when one ahead resolves. */}
          <For each={props.state.requests}>
            {(request, index) => (
              <Show
                when={props.onEnableReplies}
                fallback={
                  <RequestCard
                    request={request}
                    agentName={props.agentName}
                    respond={props.onRespond}
                    autoFocus={props.active && index() === 0}
                    onResolved={focusAfterAnswer}
                    onTyping={props.focus}
                    onOpenFile={props.onOpenFile}
                    canOpenFile={props.canOpenFile}
                  />
                }
              >
                {(onEnableReplies) => (
                  <ViewOnlyRequest
                    request={request}
                    agentName={props.agentName}
                    onEnableReplies={onEnableReplies()}
                    onOpenFile={props.onOpenFile}
                    canOpenFile={props.canOpenFile}
                  />
                )}
              </Show>
            )}
          </For>
        </div>
      </Show>
      <Show when={error()}>
        <div role="alert" class="chat-error">
          {error()}
        </div>
      </Show>
      <CommandList complete={commands} />
      <MentionList mention={mention} />
      <div class="chat-composer" classList={{ 'chat-composer-shell': c.shellMode() }}>
        {/* Laid out for the whole turn and shown once there is a draft, so typing moves nothing.
            Above the box: the composer is docked at the bottom, so a turn starting or ending
            moves neither the box nor its controls. A host's queue goes in order, so there
            Stop does it: the message that waits goes next. */}
        <Show when={working() && !props.hostQueue}>
          <button
            class="chat-interrupt btn-with-icon"
            style={{ visibility: hasContent() ? 'visible' : 'hidden' }}
            disabled={busy() || props.disabled}
            onClick={() => void c.stop(true)}
          >
            <SendIcon size={12} />
            Interrupt and send now
          </button>
        </Show>
        <div class="chat-composer-row">
          <Show when={c.shellMode()}>
            <span class="chat-shell-prompt" aria-hidden="true">
              !
            </span>
          </Show>
          <textarea
            ref={(element) => {
              textarea = element;
              props.textarea(element);
            }}
            aria-label={c.shellMode() ? 'Shell command' : `Message ${props.agentName}`}
            placeholder={placeholder()}
            spellcheck={!c.shellMode() && !mention.open()}
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={commands.matches().length > 0 || mention.listed()}
            aria-controls={
              commands.matches().length
                ? commands.listId
                : mention.listed()
                  ? mention.listId
                  : undefined
            }
            aria-activedescendant={commands.activeId() ?? mention.activeId()}
            disabled={props.disabled}
            value={shown()}
            onInput={onInput}
            onKeyUp={(event) => mention.onCaret(event.currentTarget)}
            onClick={(event) => mention.onCaret(event.currentTarget)}
            onKeyDown={(event) => {
              if (commands.onKeyDown(event) || mention.onKeyDown(event) || history.onKeyDown(event))
                return;
              const interrupt =
                !event.shiftKey &&
                !event.altKey &&
                !event.metaKey &&
                ((event.key === 'Escape' && !event.ctrlKey) ||
                  (event.key.toLowerCase() === 'c' && event.ctrlKey));
              // Leave Ctrl+C available for copying selected draft or transcript text.
              const copying =
                event.ctrlKey &&
                (event.currentTarget.selectionStart !== event.currentTarget.selectionEnd ||
                  !!window.getSelection()?.toString());
              if (interrupt && !copying && !event.isComposing && working() && !props.disabled) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) void c.stop();
                return;
              }
              // An IME edits its own composition with Backspace.
              if (
                event.key === 'Backspace' &&
                !event.isComposing &&
                leaveShell(event.currentTarget)
              ) {
                event.preventDefault();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                // Held down since a choice in the command palette, it would send the draft.
                if (!event.repeat) void c.send();
              }
            }}
            onPaste={(event) => {
              const pasted = Array.from(event.clipboardData?.files ?? []);
              if (!pasted.length) return;
              event.preventDefault();
              void c.addImages(pasted);
            }}
            onDragOver={(event) => {
              if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
            }}
            onDrop={(event) => {
              if (!event.dataTransfer?.files.length) return;
              event.preventDefault();
              c.addDropped(Array.from(event.dataTransfer.files));
            }}
          />
        </div>
        <ChatContext
          files={c.files()}
          images={c.images()}
          disabled={props.disabled || c.readingImages() || c.stopping()}
          onFiles={c.setFiles}
          onRemoveImage={c.removeImage}
          onCommentImage={c.commentImage}
        />
        <Show when={c.readingImages()}>
          <div role="status" class="chat-composer-status">
            Reading images…
          </div>
        </Show>
        <div class="chat-composer-settings">
          <ModelPicker
            state={props.state}
            disabled={props.disabled || c.sending()}
            onSelectModel={props.onSelectModel}
            onReloadModels={props.onReloadModels}
          />
          <Show when={props.onPermissionMode}>
            {(onPermissionMode) => (
              <PermissionPicker
                mode={props.permissionMode}
                disabled={
                  !!props.permissionsDisabled || props.disabled || props.state.status !== 'ready'
                }
                onChange={onPermissionMode()}
                onError={c.setError}
              />
            )}
          </Show>
          <span class="chat-session-controls">
            <ContextMeter state={props.state} />
            <Show when={moreItems().length}>
              <MoreMenu items={moreItems()} />
            </Show>
            {/* Stop's slot is kept while idle and Send stays at the edge, so neither a
                turn starting nor the first keystroke moves the controls. */}
            <button
              class="chat-stop"
              style={{ visibility: working() ? 'visible' : 'hidden' }}
              disabled={c.stopping() || !!props.onEnableReplies}
              aria-label={stopLabel()}
              title={stopLabel()}
              onClick={() => void c.stop()}
            >
              <StopSmallIcon size={16} />
            </button>
            <button
              class="chat-send"
              disabled={!c.canSubmit() || !hasContent()}
              aria-label={sendLabel()}
              // In the tooltip, not a status row: entering shell mode must not move the layout.
              title={sendTitle()}
              onClick={() => void c.send()}
            >
              <ArrowUpAltIcon size={16} />
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
