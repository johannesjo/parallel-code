import { createSignal } from 'solid-js';
import { $RAW } from 'solid-js/store';
import { validateChatImages, type ChatImage } from '../../../electron/shared/agent-chat-types';

export interface QueuedMessage {
  text: string;
  images: ChatImage[];
}

/** The view can reopen while a send awaits its receipt. Both views use the
 * same queue and attachments so completion always updates the live conversation. */
function createComposerMemory() {
  const [images, setImages] = createSignal<ChatImage[]>([]);
  const [files, setFiles] = createSignal<string[]>([]);
  const [queue, setQueue] = createSignal<QueuedMessage[]>([]);
  const [queuePaused, setQueuePaused] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [sentFromTurn, setSentFromTurn] = createSignal<number | undefined | null>(null);
  const [pending, setPending] = createSignal<PendingMessage>();
  return {
    images,
    setImages,
    files,
    setFiles,
    queue,
    setQueue,
    queuePaused,
    setQueuePaused,
    sending,
    setSending,
    sentFromTurn,
    setSentFromTurn,
    pending,
    setPending,
  };
}

/** A message on its way to the agent, shown until the agent's own copy arrives. */
export interface PendingMessage {
  text: string;
  images: ChatImage[];
  /** How many user messages the log held when this one was sent. */
  after: number;
}

// Task objects are weak keys, so closing a task also releases its unsent image data.
const composerMemories = new WeakMap<
  object,
  Map<string, ReturnType<typeof createComposerMemory>>
>();

const ownerOf = (scope: object): object => (scope as { [$RAW]?: object })[$RAW] ?? scope;

export function composerMemoryFor(scope: object, agentName: string, threadId: string) {
  const key = `${agentName}:${threadId}`;
  const owner = ownerOf(scope);
  let memories = composerMemories.get(owner);
  if (!memories) {
    memories = new Map();
    composerMemories.set(owner, memories);
  }
  let memory = memories.get(key);
  if (!memory) {
    memory = createComposerMemory();
    memories.set(key, memory);
  }
  return memory;
}

/** Whether any chat of `scope` holds what has not reached its agent: closing it would lose that. */
export function holdsUnsentMessages(scope: object): boolean {
  return [...(composerMemories.get(ownerOf(scope))?.values() ?? [])].some(
    ({ queue, images, files, sending }) =>
      queue().length > 0 || images().length > 0 || files().length > 0 || sending(),
  );
}

/** An attachment carries comments by identity, so keep the validated objects. */
export function appendComposerImages(
  memory: ReturnType<typeof composerMemoryFor>,
  added: ChatImage[],
): void {
  memory.setImages((current) => {
    const next = [...current, ...added];
    validateChatImages(next);
    return next;
  });
}
