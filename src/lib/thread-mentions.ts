/** A task an agent's text may mention: by its ID, or by its name. */
export interface ThreadRef {
  id: string;
  name: string;
}

export interface ThreadMention {
  /** Offset of the mention in the text, in UTF-16 units. */
  index: number;
  length: number;
  taskId: string;
}

// Shorter names ("UI", "Fix") turn up in ordinary prose too often to link.
const MIN_NAME_LENGTH = 4;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Where `text` mentions one of `threads`, by task ID or exact name, as a whole
 * word; a name two threads share links neither. A longer name wins over a
 * shorter one it contains, and mentions never overlap.
 */
export function findThreadMentions(text: string, threads: readonly ThreadRef[]): ThreadMention[] {
  // A name two threads share can't say which one it means; their IDs still link.
  const names = threads.map((thread) => thread.name.trim());
  const shared = new Set(names.filter((name, i) => names.indexOf(name) !== i));
  const needles = threads
    .flatMap((thread, i) => [
      { text: thread.id, taskId: thread.id },
      ...(names[i].length >= MIN_NAME_LENGTH && !shared.has(names[i])
        ? [{ text: names[i], taskId: thread.id }]
        : []),
    ])
    .filter((needle) => needle.text)
    .sort((a, b) => b.text.length - a.text.length);
  const taken: ThreadMention[] = [];
  for (const needle of needles) {
    for (let at = text.indexOf(needle.text); at !== -1; at = text.indexOf(needle.text, at + 1)) {
      const end = at + needle.text.length;
      if (!standsAlone(text, at, end)) continue;
      if (taken.some((m) => at < m.index + m.length && m.index < end)) continue;
      taken.push({ index: at, length: needle.text.length, taskId: needle.taskId });
    }
  }
  return taken.sort((a, b) => a.index - b.index);
}

/** Not part of a longer word: "Login fix" must not link inside "Login fixes". */
function standsAlone(text: string, start: number, end: number): boolean {
  const before = text[start - 1];
  const after = text[end];
  return !(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after));
}
