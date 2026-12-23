import { describe, expect, it } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { withCompactedHistory } from './claude-history.js';

const entry = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null) => ({
  type,
  uuid,
  parentUuid,
  sessionId: 's',
  message: { content: uuid },
});
const boundary = (uuid: string, logicalParentUuid: string) => ({
  type: 'system',
  subtype: 'compact_boundary',
  uuid,
  parentUuid: null,
  logicalParentUuid,
});
const summary = (uuid: string, parentUuid: string) => ({
  ...entry('user', uuid, parentUuid),
  isCompactSummary: true,
});
const replayed = (uuid: string, extra: object = {}): SessionMessage => ({
  type: 'user',
  uuid,
  session_id: 's',
  parent_tool_use_id: null,
  parent_agent_id: null,
  message: { content: uuid },
  ...extra,
});

describe('withCompactedHistory', () => {
  it('reaches back across every compaction, oldest first', () => {
    const entries = [
      entry('user', 'u1', null),
      boundary('b1', 'u1'),
      summary('s1', 'b1'),
      entry('user', 'u2', 's1'),
      boundary('b2', 'u2'),
      summary('s2', 'b2'),
      entry('user', 'u3', 's2'),
    ];
    const history = [replayed('s2', { isCompactSummary: true }), replayed('u3')];
    expect(withCompactedHistory(entries, history).map((m) => m.uuid)).toEqual(['u1', 'u2', 'u3']);
  });

  it('stops at a loop in the transcript instead of hanging', () => {
    const entries = [
      { ...entry('user', 'u1', 'u2') },
      entry('user', 'u2', 'u1'),
      boundary('b1', 'u2'),
      summary('s1', 'b1'),
    ];
    const history = [replayed('s1', { isCompactSummary: true }), replayed('u3')];
    expect(withCompactedHistory(entries, history).map((m) => m.uuid)).toEqual(['u1', 'u2', 'u3']);
  });

  it("shows a peer's note from before a compaction but not a task notification", () => {
    const meta = (uuid: string, parentUuid: string, origin: object) => ({
      ...entry('user', uuid, parentUuid),
      isMeta: true,
      origin,
    });
    const entries = [
      entry('user', 'u1', null),
      meta('peer', 'u1', { kind: 'peer', senderTaskId: 't' }),
      meta('notice', 'peer', { kind: 'task-notification' }),
      boundary('b1', 'notice'),
      summary('s1', 'b1'),
    ];
    const history = [replayed('s1', { isCompactSummary: true })];
    expect(withCompactedHistory(entries, history).map((m) => m.uuid)).toEqual(['u1', 'peer']);
  });

  it('returns the SDK history unchanged for a session that never compacted', () => {
    const entries = [entry('user', 'u1', null), entry('assistant', 'a1', 'u1')];
    const history = [replayed('u1'), replayed('a1')];
    expect(withCompactedHistory(entries, history)).toEqual(history);
  });
});
