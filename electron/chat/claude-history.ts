import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';

type Entry = Record<string, unknown> & { uuid: string };

const isEntry = (value: unknown): value is Entry =>
  !!value && typeof value === 'object' && typeof (value as Entry).uuid === 'string';
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

// shortcut: mirrors the origin kinds SDK 0.3.341 shows of injected (isMeta) text,
// such as a peer's note, while it hides expanded skills, hook feedback and task
// notifications. Re-check against the SDK's replay when upgrading it.
const SHOWN_META_ORIGINS: ReadonlySet<string> = new Set([
  'peer',
  'channel',
  'observer',
  'observer-activity',
  'slack-ping',
  'voice-call',
]);
const shownMeta = (origin: unknown): boolean =>
  !!origin &&
  typeof origin === 'object' &&
  SHOWN_META_ORIGINS.has(String((origin as { kind?: unknown }).kind));

/** Entries before `firstUuid`'s compaction, oldest first, across every earlier
 *  compaction. A boundary ends the chain (`parentUuid` null) and points back
 *  only through `logicalParentUuid`. */
function compactedEntries(byUuid: Map<string, Entry>, firstUuid: string | undefined): Entry[] {
  const earlier: Entry[] = [];
  const visited = new Set<string>();
  let past = false;
  let cursor = firstUuid ? byUuid.get(firstUuid) : undefined;
  while (cursor && !visited.has(cursor.uuid)) {
    visited.add(cursor.uuid);
    if (past) earlier.push(cursor);
    const boundary = cursor.subtype === 'compact_boundary';
    if (boundary) past = true;
    const parent =
      text(cursor.parentUuid) ?? (boundary ? text(cursor.logicalParentUuid) : undefined);
    cursor = parent ? byUuid.get(parent) : undefined;
  }
  return earlier.reverse();
}

/**
 * The SDK replays a Claude session only from its last compaction, so a resumed
 * chat would lose everything the user saw before it. Prepend that from the raw
 * transcript, and drop the compaction summaries, which nobody typed.
 */
export function withCompactedHistory(
  entries: readonly unknown[],
  history: readonly SessionMessage[],
): SessionMessage[] {
  const byUuid = new Map(entries.filter(isEntry).map((entry) => [entry.uuid, entry]));
  const earlier = compactedEntries(byUuid, history[0]?.uuid)
    .filter(
      (entry) =>
        (entry.type === 'user' || entry.type === 'assistant') &&
        !entry.isSidechain &&
        entry.isCompactSummary !== true &&
        (entry.isMeta !== true || shownMeta(entry.origin)),
    )
    .map(
      (entry): SessionMessage => ({
        type: entry.type as 'user' | 'assistant',
        uuid: entry.uuid,
        session_id: text(entry.sessionId) ?? '',
        message: entry.message,
        parent_tool_use_id: null,
        parent_agent_id: null,
      }),
    );
  // A compaction keeps its last few messages, so they also come after the boundary.
  const seen = new Set<string>();
  return [...earlier, ...history].filter((message) => {
    // The SDK marks its own summary, so this holds when the transcript cannot be read.
    if (seen.has(message.uuid) || (message as { isCompactSummary?: unknown }).isCompactSummary)
      return false;
    seen.add(message.uuid);
    return true;
  });
}
