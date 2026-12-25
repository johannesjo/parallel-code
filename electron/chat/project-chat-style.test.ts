import { describe, expect, it } from 'vitest';
import { PROJECT_CHAT_STYLE, withProjectChatStyle } from './project-chat-style.js';

describe('withProjectChatStyle', () => {
  const chat = 'kanban-agent-p1';

  it("appends Project chat's style to a terminal Claude Code launch", () => {
    expect(withProjectChatStyle('/opt/bin/claude', chat, ['--resume', 's'])).toEqual([
      '--resume',
      's',
      '--append-system-prompt',
      PROJECT_CHAT_STYLE,
    ]);
    expect(PROJECT_CHAT_STYLE).toContain("relation 'independent'");
    expect(PROJECT_CHAT_STYLE).toContain('list_created_tasks');
  });

  it('leaves other sessions, agents, shells and a user flag alone', () => {
    expect(withProjectChatStyle('claude', 'task-1', ['-c'])).toEqual(['-c']);
    expect(withProjectChatStyle('claude', undefined, [])).toEqual([]);
    expect(withProjectChatStyle('codex', chat, [])).toEqual([]);
    expect(withProjectChatStyle('claude', chat, [], true)).toEqual([]);
    for (const own of [['--append-system-prompt', 'mine'], ['--append-system-prompt=mine']])
      expect(withProjectChatStyle('claude', chat, own)).toEqual(own);
  });
});
