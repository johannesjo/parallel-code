import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import {
  validateChatImages,
  type AgentChatState,
  type ChatImage,
} from '../../../electron/shared/agent-chat-types';
import { readChatImages } from './ChatContext';
import {
  appendComposerImages,
  type composerMemoryFor,
  type PendingMessage,
  type QueuedMessage,
} from './composer-memory';
import type { MarkupShape } from '../../lib/image-markup';
import { errMessage } from '../../lib/log';
import { markupFor, notesText, renderMarkup } from '../../lib/marked-image';
import { shellCommand } from '../../lib/shell-command';
import { sideQuestion } from './SideQuestions';

/** A queue the host keeps for the agent, as the desktop does for Project chat. */
export interface HostQueue {
  /** Takes a message at any time, also mid-turn or while the chat is stopped, and tells
   *  whether the agent gets it now or it waits there. Used instead of `onSend`. */
  add: (text: string, images: ChatImage[]) => Promise<'sending' | 'waiting'>;
  /** What waits there and why; empty when nothing does. */
  waiting: string;
}

export interface SavedMessage {
  id: string;
  kind: 'typed' | 'phone';
  text: string;
  images?: ChatImage[];
  /** It stays until the user sends it on. */
  held?: boolean;
}

/** A queue the app keeps and saves, as for Project chat on the desktop. It takes every
 *  message, whatever the agent is doing, and sends what waits by itself. */
export interface SavedQueue {
  /** What waits, oldest first. */
  messages: SavedMessage[];
  /** What is on its way to the agent, as one message, until the log has it. */
  sending?: PendingMessage;
  /** Everything that waits, but for what is held, goes in one turn. */
  together: boolean;
  /** An error in the chat holds all of it until the user sends something or sends it on. */
  stuck: boolean;
  /** Why the last try did not get through, while another is due. */
  failure: string;
  /** Takes a message or a `!` command, or throws when it has no room. Used instead of `onSend`. */
  add: (text: string, images: ChatImage[]) => void;
  remove: (id: string) => void;
  /** The user stopped the agent: what waits stays until `sendOn`. */
  hold: () => void;
  sendOn: () => void;
}

export interface ComposerInput {
  state: AgentChatState;
  draft: string;
  disabled: boolean;
  onDraft: (text: string) => void;
  /** The user sent a prompt or command, which may still wait in the queue before `onSend`. */
  onSubmit?: () => void;
  onSend: (text: string, images: ChatImage[]) => Promise<void>;
  /** Set where messages wait with the host rather than in this composer. */
  hostQueue?: HostQueue;
  /** Set where the app saves what waits; this composer then keeps no queue of its own. */
  savedQueue?: SavedQueue;
  /** Runs a `!` command; without it, a message starting with `!` goes to the agent. */
  onShell?: (command: string) => Promise<void>;
  /** Asks a `/btw` question beside the conversation; without it, `/btw` goes to the agent. */
  onAside?: (question: string) => void;
  onStop: () => Promise<void>;
  /** Path to reference for a dropped file, or undefined when it has none on disk. */
  dropPathFor?: (file: File) => string | undefined;
}

const MAX_MESSAGE = 100_000;
const TOO_LONG = 'Enter a message of at most 100,000 characters.';

/**
 * The composer's state machine: attachments, the follow-up queue, and the
 * send / queue / interrupt paths. The draft text itself lives in the task store.
 */
export function createComposer(props: ComposerInput, memory: ReturnType<typeof composerMemoryFor>) {
  const {
    images,
    setImages,
    files,
    setFiles,
    queue,
    setQueue,
    queuePaused,
    setQueuePaused,
    sending: transmitting,
    setSending,
    sentFromTurn,
    setSentFromTurn,
    pending,
    setPending,
  } = memory;
  // The host takes a message whatever the agent is doing, so there only a failed one
  // waits for the user.
  const pauseQueue = () => !props.hostQueue && setQueuePaused(true);
  // Reopening a conversation requires an explicit retry of anything still waiting.
  if (queue().length) pauseQueue();
  const [readingImages, setReadingImages] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  const [error, setError] = createSignal('');
  const sending = () => transmitting() || !!props.savedQueue?.sending;
  // A phone can acknowledge a send before publishing the next turn's frame.
  // Remember which ready turn we used so another message waits for a fresh one.
  const turnTaken = () =>
    props.state.status === 'working' ||
    (props.state.status === 'ready' && (sending() || sentFromTurn() === props.state.startedAt));
  // With a host's queue, this one only keeps the order while a message is on its way there.
  const willQueue = () => {
    if (props.savedQueue)
      return turnTaken() || props.state.status !== 'ready' || props.state.requests.length > 0;
    return props.hostQueue ? sending() : turnTaken();
  };
  const canTransmit = () =>
    !willQueue() &&
    !stopping() &&
    !props.disabled &&
    (!!props.hostQueue || props.state.status === 'ready');
  let disposed = false;
  onCleanup(() => (disposed = true));

  const dequeue = (sent: QueuedMessage) =>
    setQueue((entries) => entries.filter((entry) => entry !== sent));

  /** Hands a message to the host's queue. The log shows it as sending only while it is on
   *  its way to the agent; an earlier message still on its way keeps that place. */
  async function handOver(host: HostQueue, text: string, attached: ChatImage[]) {
    const turn = props.state.startedAt;
    const copy: PendingMessage = { text, images: attached, after: userCount() };
    const show = () => setPending((shown) => shown ?? copy);
    const drop = () => setPending((shown) => (shown === copy ? undefined : shown));
    // At once where nothing in sight makes it wait.
    if (props.state.status === 'ready' && !props.state.backgroundTasks && !host.waiting) show();
    try {
      if ((await host.add(text, attached)) === 'waiting') drop();
      else
        batch(() => {
          setSentFromTurn(turn);
          show();
        });
    } catch (err) {
      drop();
      throw err;
    }
  }

  /** Delivers one message. A queued one leaves the queue in the same update that
   *  frees the composer, so the queue never sees it as still waiting. */
  async function transmit(
    text: string,
    attached: ChatImage[],
    from: { queued?: QueuedMessage; shown?: PendingMessage } = {},
  ) {
    if (!canTransmit()) return false;
    const host = props.hostQueue;
    batch(() => {
      if (!host) setSentFromTurn(props.state.startedAt);
      setSending(true);
      setError('');
      if (from.shown) setPending(from.shown);
    });
    try {
      const command = props.onShell && shellCommand(text);
      if (command) await props.onShell?.(command);
      else if (host) await handOver(host, text, attached);
      else await props.onSend(text, attached);
      batch(() => {
        if (from.queued) dequeue(from.queued);
        setSending(false);
      });
      // With the view gone nothing below watches the queue; the host still takes the rest.
      if (host && disposed) sendNext();
      return true;
    } catch (err) {
      batch(() => {
        if (!disposed) setError(String(err));
        setQueuePaused(true);
        if (!host) setSentFromTurn(null);
        setSending(false);
      });
      return false;
    }
  }

  /** Sends the oldest queued message, unless something holds the queue. */
  function sendNext() {
    const next = queue()[0];
    if (!next || queuePaused() || !canTransmit()) return;
    void untrack(() => transmit(next.text, next.images, { queued: next }));
  }

  const composedText = (text: string, referenced = files(), attached = images()) =>
    [
      text.trim(),
      notesText(attached),
      referenced.length
        ? `Referenced files:\n${referenced.map((file) => JSON.stringify(file)).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n') || 'Please examine the attached images.';

  /** Clears only what was sent; anything added since stays for the next message. */
  function clearSent(draft: string, attached: ChatImage[], referenced: string[]) {
    if (props.draft === draft) props.onDraft('');
    if (attached.length) {
      // Stop & Send can wait for an interrupt while the viewer adds to the draft.
      setImages((current) => current.filter((image) => !attached.includes(image)));
    }
    if (files() === referenced) setFiles([]);
  }

  const userCount = () => props.state.items.filter((item) => item.kind === 'user').length;

  /** What a draft sends: a shell command leaves the attachments for the next message. */
  function outgoing(text: string) {
    const shell = props.onShell && shellCommand(text) !== undefined;
    const attached = shell ? [] : images();
    const referenced = shell ? [] : files();
    const message = shell ? text.trim() : composedText(text, referenced, attached);
    return { shell, attached, referenced, message };
  }

  // Queueing only changes local state, even while the current send awaits its receipt.
  const canSubmit = () =>
    !props.disabled &&
    !readingImages() &&
    (!!props.savedQueue ||
      (!stopping() &&
        (!!props.hostQueue || props.state.status === 'working' || props.state.status === 'ready')));

  /** Leaves the draft with the app's queue; keeps it, and says why, when that has no room. */
  function saveDraft(saved: SavedQueue, draft: string): boolean {
    const { attached, referenced, message } = outgoing(draft);
    props.onSubmit?.();
    try {
      saved.add(message, attached);
    } catch (err) {
      setError(errMessage(err));
      return false;
    }
    setError('');
    clearSent(draft, attached, referenced);
    return true;
  }

  async function send(text = props.draft) {
    if (!canSubmit()) return;
    // A side question skips the queue: Claude answers it mid-turn, outside the conversation.
    const aside = props.onAside && sideQuestion(text);
    if (aside !== undefined) {
      if (!aside) setError('Type a question after /btw.');
      else {
        setError('');
        props.onAside?.(aside);
        if (props.draft === text) props.onDraft('');
      }
      return;
    }
    const { shell, attached, referenced, message } = outgoing(text);
    if (shell ? !shellCommand(text) : !text.trim() && !attached.length && !referenced.length)
      return;
    if (message.length > MAX_MESSAGE) {
      setError(TOO_LONG);
      return;
    }
    if (props.savedQueue) {
      saveDraft(props.savedQueue, text);
      return;
    }
    props.onSubmit?.();
    if (willQueue()) {
      // A pause holds the messages queued before it; a Stop or failed send from an
      // earlier turn must not hold back a queue the user starts afresh.
      if (!queue().length) setQueuePaused(false);
      setQueue((entries) => [...entries, { text: message, images: attached }]);
      clearSent(text, attached, referenced);
      return;
    }
    // The agent confirms a message only once it starts answering, which can take
    // seconds; the composer empties now and the message shows as sending meanwhile.
    clearSent(text, attached, referenced);
    // A command shows up in the log as soon as it starts; nothing to stand in for it.
    // With a host's queue, `handOver` tells whether the message goes at all.
    const shown =
      shell || props.hostQueue
        ? undefined
        : { text: message, images: attached, after: userCount() };
    if (await transmit(message, attached, { shown })) return;
    batch(() => {
      if (shown) setPending(undefined);
      // Keep the rejected text and its attachments together, even if the user
      // has already started composing or queuing the next message.
      if (
        disposed ||
        props.draft ||
        images().length ||
        files().length ||
        readingImages() ||
        queue().length
      ) {
        setQueuePaused(true);
        setQueue((entries) => [{ text: message, images: attached }, ...entries]);
      } else {
        props.onDraft(text);
        setImages(attached);
        setFiles(referenced);
      }
    });
  }

  // The sending copy gives way to the agent's own once the log has it, or once
  // the turn is over in case the agent never echoes it.
  createEffect(() => {
    const sent = pending();
    if (sent && !sending() && (userCount() > sent.after || !turnTaken())) setPending(undefined);
  });
  // A memo: the view scrolls to the latest message whenever this changes, and the
  // item count it reads changes on every streamed frame.
  const pendingMessage = createMemo(() => {
    const sent = props.savedQueue ? props.savedQueue.sending : pending();
    return sent && userCount() <= sent.after ? sent : undefined;
  });

  // The turn a message was sent from is over once the chat leaves it.
  createEffect(() => {
    if (props.state.status !== 'ready') setSentFromTurn(null);
  });

  // Send the next queued follow-up once the agent is idle and nothing needs the user;
  // a host's queue waits for that itself.
  createEffect(() => {
    if (props.hostQueue || !(props.state.requests.length || props.state.error)) sendNext();
  });

  // A reconnect replaces the agent process; queued work waits for an explicit retry.
  createEffect(() => {
    const status = props.state.status;
    if ((status === 'closed' || status === 'starting') && untrack(queue).length) pauseQueue();
  });

  function retryQueue() {
    const next = queue()[0];
    setQueuePaused(false);
    if (next) void transmit(next.text, next.images, { queued: next });
  }

  async function stop(interruptAndSend = false) {
    if (stopping()) return;
    const draft = props.draft;
    const { attached, referenced, message } = outgoing(draft);
    if (interruptAndSend && message.length > MAX_MESSAGE) {
      setError(TOO_LONG);
      return;
    }
    const saved = props.savedQueue;
    // The app's queue hears of it first: it sends what waits as soon as the turn ends.
    if (!interruptAndSend) saved?.hold();
    else if (!saved) props.onSubmit?.();
    else if (!saveDraft(saved, draft)) return;
    batch(() => {
      setStopping(true);
      pauseQueue();
      setError('');
    });
    try {
      await props.onStop();
      if (disposed || !interruptAndSend || saved) return;
      batch(() => {
        setQueue((entries) => [{ text: message, images: attached }, ...entries]);
        clearSent(draft, attached, referenced);
        setQueuePaused(false);
      });
    } catch (err) {
      if (!disposed) setError(String(err));
    } finally {
      if (!disposed) setStopping(false);
    }
  }

  async function addImages(selected: File[]) {
    if (readingImages() || stopping() || props.disabled) return;
    setReadingImages(true);
    setError('');
    try {
      const added = await readChatImages(selected);
      if (!disposed) appendComposerImages(memory, added);
    } catch (err) {
      if (!disposed) setError(String(err));
    } finally {
      if (!disposed) setReadingImages(false);
    }
  }

  /** Images attach inline; other files are referenced by path, so they need one on disk. */
  function addDropped(dropped: File[]) {
    if (stopping() || props.disabled) return;
    const isImage = (file: File) => file.type.startsWith('image/');
    const others = dropped
      .filter((file) => !isImage(file))
      .map((file) => ({ name: file.name, path: props.dropPathFor?.(file) }));
    const paths = others.flatMap((file) => file.path ?? []);
    const rejected = others.filter((file) => !file.path).map((file) => file.name);
    if (paths.length) setFiles((current) => [...new Set([...current, ...paths])]);
    const pictures = dropped.filter(isImage);
    if (pictures.length) void addImages(pictures);
    if (rejected.length)
      setError(
        `No file on disk for: ${rejected.join(', ')}. Save it first, then drop the saved file.`,
      );
  }

  /** Puts earlier text back in the composer, asking before it replaces a draft. */
  function reuse(text: string, attached: ChatImage[] = []) {
    if (props.draft.trim() && !window.confirm('Replace the unsent draft with this prompt?'))
      return false;
    props.onDraft(text);
    // The text already lists any comments; copies keep them from being listed twice.
    setImages(attached.map((image) => ({ ...image })));
    setFiles([]);
    return true;
  }

  /** Replaces an attached image's marks, redrawing them from the original. */
  async function commentImage(image: ChatImage, shapes: MarkupShape[]) {
    const rendered = await renderMarkup(markupFor(image)?.original ?? image, shapes);
    const next = images().map((entry) => (entry === image ? rendered : entry));
    validateChatImages(next);
    setImages(next);
  }

  function editQueued(entry: QueuedMessage) {
    if (!reuse(entry.text, entry.images)) return false;
    dequeue(entry);
    return true;
  }

  return {
    /** Shell commands can run here at all. */
    canRunShell: () => !!props.onShell,
    /** `/btw` questions open a side panel here instead of going to the agent. */
    canAsk: () => !!props.onAside,
    /** The draft is a `/btw` question, answered beside the conversation. */
    sideMode: () => !!props.onAside && sideQuestion(props.draft) !== undefined,
    /** The draft is a `!` command, so sending runs it instead of messaging the agent. */
    shellMode: () => !!props.onShell && shellCommand(props.draft) !== undefined,
    images,
    files,
    setFiles,
    removeImage: (index: number) => setImages(images().filter((_, i) => i !== index)),
    commentImage,
    pendingMessage,
    queue,
    queuePaused,
    dequeue,
    retryQueue,
    editQueued,
    reuse,
    readingImages,
    sending,
    canSubmit,
    canTransmit,
    turnTaken,
    willQueue,
    stopping,
    error,
    setError,
    send,
    stop,
    addImages,
    addDropped,
  };
}

export type Composer = ReturnType<typeof createComposer>;
