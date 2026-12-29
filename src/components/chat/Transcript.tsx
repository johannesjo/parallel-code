import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from 'solid-js';
import { insert } from 'solid-js/web';
import type {
  AgentChatState,
  ChatImage,
  ChatItem,
} from '../../../electron/shared/agent-chat-types';
import { errMessage, warn } from '../../lib/log';
import { openImageLightbox } from '../../lib/lightbox';
import { appMessageLabel } from '../../lib/project-chat-app-messages';
import { CheckIcon, ChevronRightIcon, CopyIcon } from '../icons';
import { ActivityGroup, CommandOutput, type ActivityActions } from './ActivityGroup';
import { createChatMarkdown } from './chat-markdown';
import { messageTime, turnLength } from './chat-time';
import { createBuildUp } from './create-build-up';
import { createReveal } from './create-reveal';
import { LinkedImages, imageLinks, type LinkedImageSource } from './LinkedImages';

type TranscriptProps = ActivityActions & {
  state: AgentChatState;
  /** The user's message while the agent has yet to confirm it. */
  pending?: { text: string; images: ChatImage[] };
  /** Reads the image files answers link to; omitted where they show as links only. */
  linkedImages?: LinkedImageSource;
  /** Nobody sees the chat now; see ChatProps. */
  offScreen?: boolean;
  /** Replaces the default invitation shown before the first message. */
  empty?: ChatEmptyState;
};

type TranscriptPlacement = {
  /** Adds earlier entries without moving the reader; see ChatScrollControls. */
  addAbove: (change: () => void) => boolean;
  /** The reader scrolled up, so the earlier entries are wanted too. */
  readingBack: boolean;
  /** Receives a way to have the entry with an id, and those around it, in the page now. */
  onBuild: (build: (id: string) => void) => void;
};

/** What an empty conversation invites the user to do. */
export interface ChatEmptyState {
  title: string;
  text: string;
  /** A first step the user can take with one click; `hint` says what it does. */
  action?: { label: string; hint: string; disabled: boolean; run: () => void };
}

function CopyButton(props: { text: string; label?: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return (
    <button
      class="chat-copy"
      aria-label={copied() ? 'Copied' : (props.label ?? 'Copy message')}
      title={copied() ? 'Copied' : (props.label ?? 'Copy message')}
      data-copied={copied()}
      onClick={() =>
        void navigator.clipboard.writeText(props.text).then(
          () => {
            setCopied(true);
            clearTimeout(timer);
            timer = setTimeout(() => setCopied(false), 1500);
          },
          (err: unknown) => warn('chat', 'Copy failed', { error: errMessage(err) }),
        )
      }
    >
      {copied() ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
    </button>
  );
}

/** A message the app sent, such as task reports: one line the reader can open. */
function AppMessage(props: { item: ChatItem; label: string }) {
  return (
    <div data-chat-id={props.item.id} class="chat-app-message">
      <details>
        <summary>
          <span class="chat-activity-chevron" aria-hidden="true">
            <ChevronRightIcon size={14} />
          </span>
          {props.label}
        </summary>
        <pre>{props.item.text}</pre>
      </details>
    </div>
  );
}

function UserMessage(props: { item: ChatItem; sending?: boolean }) {
  return (
    <div
      data-chat-id={props.item.id}
      class="chat-user-turn"
      classList={{ 'chat-user-sending': props.sending }}
      aria-busy={props.sending}
    >
      <span class="chat-speaker">
        {props.sending ? 'You · Sending…' : 'You'}
        <Show when={!props.sending && props.item.at}>
          {(at) => (
            <>
              {' · '}
              <time dateTime={new Date(at()).toISOString()} title={new Date(at()).toLocaleString()}>
                {messageTime(at())}
              </time>
            </>
          )}
        </Show>
      </span>
      <div class="chat-user-message">{props.item.text}</div>
      <For each={props.item.images}>
        {(image) => {
          const src = `data:${image.mediaType};base64,${image.data}`;
          return (
            <button
              type="button"
              class="chat-image-open"
              aria-label={`Enlarge ${image.name}`}
              title={`Enlarge ${image.name}`}
              onClick={(e) => openImageLightbox(src, image.name, e.currentTarget)}
            >
              <img class="chat-image" src={src} alt={image.name} />
            </button>
          );
        }}
      </For>
      <Show when={!props.sending}>
        <div class="chat-message-actions">
          <CopyButton text={props.item.text} />
        </div>
      </Show>
    </div>
  );
}

const shellStatus = { running: 'Running…', failed: 'Failed', interrupted: 'Stopped' } as const;

/** A command the user ran with `!`: theirs, so it sits with their messages, and
 *  apart from the agent's activity, which collapses. */
function ShellMessage(props: { item: ChatItem }) {
  const activity = () => props.item.activity;
  const status = () => {
    const current = activity();
    if (!current) return '';
    const label =
      current.status in shellStatus ? shellStatus[current.status as keyof typeof shellStatus] : '';
    const exit = current.exitCode ? `exit ${current.exitCode}` : '';
    return [label, exit].filter(Boolean).join(' · ');
  };
  return (
    <div
      data-chat-id={props.item.id}
      class="chat-user-turn chat-shell-turn"
      data-status={activity()?.status}
    >
      <span class="chat-speaker">You · Shell{status() ? ` · ${status()}` : ''}</span>
      <CommandOutput
        command={activity()?.command ?? ''}
        output={props.item.text}
        running={activity()?.status === 'running'}
      />
      <Show when={activity()?.status !== 'running' && props.item.text}>
        <div class="chat-message-actions">
          <CopyButton text={props.item.text} label="Copy output" />
        </div>
      </Show>
    </div>
  );
}

function AssistantMessage(props: {
  item: ChatItem;
  streaming: boolean;
  offScreen?: boolean;
  linkedImages?: LinkedImageSource;
}) {
  const text = createReveal(
    () => props.item.text,
    () => props.streaming,
    () => props.offScreen === true,
  );
  const html = createChatMarkdown(text, () => props.streaming);
  let markdown!: HTMLDivElement;
  const [images, setImages] = createSignal<string[]>([]);
  // Read from the rendered links, so a relative name counts once its file is found. A
  // path still streaming in is incomplete. A finished answer counts as streaming again
  // until the next turn's first item arrives; its thumbnails stay, or the log would jump.
  createEffect(() => {
    html();
    if (!props.streaming) setImages(imageLinks(markdown));
  });
  // The sanitizer forbids buttons in agent markup, so code-block copy buttons and
  // image openers are added to the rendered DOM. A block still streaming is incomplete; no button.
  createEffect(() => {
    html();
    if (props.streaming) return;
    for (const pre of markdown.querySelectorAll('pre')) {
      const wrapper = document.createElement('div');
      wrapper.className = 'chat-code';
      // Marked ends unhighlighted code with a newline that the fence did not contain.
      const code = (pre.textContent ?? '').replace(/\n$/, '');
      pre.replaceWith(wrapper);
      wrapper.append(pre);
      insert(wrapper, () => <CopyButton text={code} label="Copy code" />, null);
      // The HTML can stay while streaming flips, so unwrap rather than wrap twice.
      onCleanup(() => wrapper.replaceWith(pre));
    }
    // An image inside a link keeps the link's click.
    for (const image of markdown.querySelectorAll('img:not(a img)')) {
      if (!(image instanceof HTMLImageElement)) continue;
      const label = image.alt || 'image';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'chat-image-open';
      open.setAttribute('aria-label', `Enlarge ${label}`);
      open.title = `Enlarge ${label}`;
      open.addEventListener('click', () => openImageLightbox(image.src, image.alt, open));
      image.replaceWith(open);
      open.append(image);
      onCleanup(() => open.replaceWith(image));
    }
  });
  return (
    <div data-chat-id={props.item.id} class="chat-answer">
      {/* eslint-disable-next-line solid/no-innerhtml -- sanitized by renderChatMarkdown */}
      <div ref={markdown} class="plan-markdown chat-markdown" innerHTML={html()} />
      <Show when={props.linkedImages}>
        {(source) => <LinkedImages links={images()} source={source()} />}
      </Show>
      <Show when={!props.streaming}>
        <div class="chat-message-actions">
          <Show when={props.item.tookMs !== undefined}>
            <span class="chat-took">Worked for {turnLength(props.item.tookMs ?? 0)}</span>
          </Show>
          <CopyButton text={props.item.text} />
        </div>
      </Show>
    </div>
  );
}

/** Claude labels MCP calls `mcp__server__tool`; Codex labels them `server / tool`. */
function publishedTour(item: ChatItem) {
  return (
    item.activity?.status === 'completed' && /(?:__| \/ )tour_publish$/.test(item.activity.label)
  );
}

/** Narration is one short line ("Let me check…"). Agents also answer first and
 *  then check something before their closing words; that answer has paragraphs
 *  or lists, or runs long, and must stay visible. */
const NARRATION_MAX = 200;
function isNarration(text: string) {
  return text.length <= NARRATION_MAX && !text.trim().includes('\n');
}

/** Tool calls, and the thinking between them, which would otherwise split a run. */
const runKind = (item: ChatItem | undefined) => item?.kind === 'tool' || item?.kind === 'thinking';

/** Whether `items[index]` belongs to a run of tool calls. In a quiet chat, so does
 *  narration that leads into a call when the agent says more later in the turn.
 *  The turn's last message stays, even when bookkeeping calls (publishing a card,
 *  requesting finish) follow it. */
function inRun(items: readonly ChatItem[], index: number, quiet: boolean | undefined) {
  const item = items[index];
  if (runKind(item)) return true;
  if (!quiet || item?.kind !== 'assistant' || !runKind(items[index + 1])) return false;
  if (!isNarration(item.text)) return false;
  // The turn ends at the next thing the user did.
  for (let i = index + 2; i < items.length; i++) {
    if (items[i].kind === 'assistant') return true;
    if (!runKind(items[i])) return false;
  }
  return false;
}

/** Where the run holding `items[index]` begins. A run renders as one group at its head,
 *  so showing entries from the middle of one would leave out the whole group. */
function runStart(items: readonly ChatItem[], index: number, quiet: boolean | undefined) {
  if (!inRun(items, index, quiet)) return index;
  let start = index;
  while (start > 0 && inRun(items, start - 1, quiet)) start--;
  return start;
}

/** Whether a request holds up one of `run`'s calls. A request naming no call the
 *  transcript shows (or none at all) could hold up any running call. */
function waitsOn(state: AgentChatState, run: readonly ChatItem[]) {
  return state.requests.some(
    ({ callId }) =>
      !callId ||
      run.some((item) => item.id === callId) ||
      !state.items.some((item) => item.id === callId),
  );
}

/** Consecutive run items render as one group at the run's first tool call, so the
 *  group stays mounted (and its calls open) when narration before that call joins
 *  the run later. Such narration renders nothing itself; it sits just above. */
function TranscriptEntry(
  props: TranscriptProps & { item: ChatItem; index: number; latestTour?: ChatItem },
) {
  const items = () => props.state.items;
  const quiet = () => props.quiet;
  // Memos, so that a frame appending one item re-runs only what that item changes:
  // every entry reads the item list, but few of their answers move.
  const member = createMemo(() => inRun(items(), props.index, quiet()));
  const headsRun = createMemo(() => {
    if (!runKind(props.item)) return false;
    const before = props.index - 1;
    if (before < 0 || !inRun(items(), before, quiet())) return true;
    // Narration only joins a run right before a call, so one item back decides.
    return (
      items()[before].kind === 'assistant' && (before === 0 || !inRun(items(), before - 1, quiet()))
    );
  });
  const run = createMemo(
    () => {
      const members: ChatItem[] = [];
      if (!headsRun()) return members;
      const lead = items()[props.index - 1];
      if (lead?.kind === 'assistant' && inRun(items(), props.index - 1, quiet()))
        members.push(lead);
      for (let i = props.index; i < items().length && inRun(items(), i, quiet()); i++)
        members.push(items()[i]);
      return members;
    },
    [],
    // Items keep their identity across frames, so equal members mean an unchanged run.
    { equals: (a, b) => a.length === b.length && a.every((item, i) => item === b[i]) },
  );
  const streaming = createMemo(
    () => props.state.status === 'working' && items().at(-1) === props.item,
  );
  return (
    <Switch>
      <Match when={props.item.kind === 'user' && appMessageLabel(props.item.text)}>
        {(label) => <AppMessage item={props.item} label={label()} />}
      </Match>
      <Match when={props.item.kind === 'user'}>
        <UserMessage item={props.item} />
      </Match>
      <Match when={props.item.kind === 'shell'}>
        <ShellMessage item={props.item} />
      </Match>
      <Match when={props.item.kind === 'assistant' && !member()}>
        <AssistantMessage
          item={props.item}
          streaming={streaming()}
          offScreen={props.offScreen}
          linkedImages={props.linkedImages}
        />
      </Match>
      <Match when={headsRun()}>
        <ActivityGroup
          items={run()}
          onReview={props.onReview}
          onOpenFile={props.onOpenFile}
          canOpenFile={props.canOpenFile}
          threadsIn={props.threadsIn}
          quiet={props.quiet}
          waiting={waitsOn(props.state, run())}
          // Only the newest tour is held, so only the run that published it opens it.
          onOpenTour={
            props.latestTour && run().includes(props.latestTour) ? props.onOpenTour : undefined
          }
        />
      </Match>
    </Switch>
  );
}

/** The conversation log. Completed turns stay mounted: search, selections and
 *  disclosure state belong to the reader, even while the next turn streams.
 *  Entries nobody has looked for yet are missing; see createBuildUp. */
export function Transcript(props: TranscriptProps & TranscriptPlacement) {
  let top!: HTMLDivElement;
  let log!: HTMLDivElement;
  const latestTour = createMemo(
    () => props.onOpenTour && props.state.items.findLast(publishedTour),
  );
  const { ranges, buildAround } = createBuildUp({
    top: () => top,
    log: () => log,
    count: () => props.state.items.length,
    groupStart: (index) => runStart(props.state.items, index, props.quiet),
    readingBack: () => props.readingBack,
    addAbove: (change) => props.addAbove(change),
  });
  // Give For only the entries we need. A Show per hidden message would still mount
  // thousands of reactive owners. Key by the item itself so adding earlier entries
  // preserves open groups and selections, and keep the original indices for runs.
  const visible = createMemo(() => {
    const items = props.state.items;
    const rows: (ChatItem | null)[] = [];
    const indices: number[] = [];
    for (const { start, end } of ranges()) {
      const stop = Math.min(end, items.length);
      for (let i = start; i < stop; i++) {
        indices[rows.length] = i;
        rows.push(items[i]);
      }
      if (end < items.length) rows.push(null);
    }
    return { rows, indices };
  });
  const build = (id: string) => {
    const index = props.state.items.findIndex((item) => item.id === id);
    if (index >= 0) buildAround(index);
  };
  onMount(() => props.onBuild(build));
  return (
    <>
      <div ref={top} />
      <div ref={log} class="chat-transcript">
        <Show
          when={props.state.items.length || props.pending}
          fallback={
            <div class="chat-empty">
              <strong>{props.empty?.title ?? 'What would you like to work on?'}</strong>
              <p>
                {props.empty?.text ??
                  'Describe a change or ask about the code. Type @ or drop files to reference them; paste or drop images.'}
              </p>
              <Show when={props.empty?.action}>
                {(action) => (
                  <div class="chat-empty-action">
                    <button
                      type="button"
                      disabled={action().disabled}
                      onClick={() => action().run()}
                    >
                      {action().label}
                    </button>
                    <span>{action().hint}</span>
                  </div>
                )}
              </Show>
            </div>
          }
        >
          <For each={visible().rows}>
            {(item, index) => {
              if (!item) return <div class="chat-gap">Loading messages…</div>;
              const position = createMemo(() => visible().indices[index()]);
              return (
                <TranscriptEntry
                  {...props}
                  item={item}
                  index={position()}
                  latestTour={latestTour()}
                />
              );
            }}
          </For>
          <Show when={props.pending}>
            {(pending) => (
              <UserMessage item={{ id: 'sending', kind: 'user', ...pending() }} sending />
            )}
          </Show>
        </Show>
      </div>
    </>
  );
}
