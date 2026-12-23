import { describe, expect, it } from 'vitest';
import type { ChatImage } from '../../electron/shared/agent-chat-types';
import {
  TASK_REPORTS_HEAD,
  type OwnMessage,
  type ProjectChatOutboxItem,
} from './project-chat-outbox';
import { fitsTerminal, nextOwnMessages, ownMessagesContent } from './project-chat-own-messages';

const AT = '2026-12-22T10:00:00.000Z';
const shot: ChatImage = { name: 'shot.png', mediaType: 'image/png', data: 'TUFSSw==' };

const typed = (text: string, more: Partial<OwnMessage & { images: ChatImage[] }> = {}) =>
  ({ id: text, kind: 'typed', text, createdAt: AT, ...more }) as OwnMessage;
const phone = (text: string): OwnMessage => ({ id: text, kind: 'phone', text, createdAt: AT });
const setup: ProjectChatOutboxItem = { id: 'setup', kind: 'setup', createdAt: AT };

/** Every turn it takes to send all of them, as the texts each holds. */
function turns(items: ProjectChatOutboxItem[]): string[][] {
  const all: string[][] = [];
  for (let rest = items; ; ) {
    const turn = nextOwnMessages(rest);
    if (!turn.length) return all;
    all.push(turn.map((item) => item.text));
    rest = rest.filter((item) => !turn.some((sent) => sent.id === item.id));
  }
}

describe('nextOwnMessages', () => {
  it('takes everything the user wrote, here and on the phone, in one turn and in order', () => {
    const waiting = [typed('Dark mode'), setup, phone('Fix the login'), typed('Bigger icons')];
    expect(turns(waiting)).toEqual([['Dark mode', 'Fix the login', 'Bigger icons']]);
    expect(ownMessagesContent(nextOwnMessages(waiting))).toEqual({
      text: 'Dark mode\n\nFix the login\n\nBigger icons',
      images: [],
    });
  });

  it('leaves out what the user stopped', () => {
    expect(turns([typed('First', { held: true }), typed('Second')])).toEqual([['Second']]);
    expect(turns([typed('First', { held: true })])).toEqual([]);
  });

  it('gives a command, a skill and what reads as the app’s own text a turn each', () => {
    const alone = ['/compact', '$review the plan', '!npm test', `${TASK_REPORTS_HEAD}\n- A`];
    for (const text of alone)
      expect(turns([typed('Idea'), typed(text), typed('Another'), typed('One more')])).toEqual([
        ['Idea'],
        [text],
        ['Another', 'One more'],
      ]);
    // On the phone `!` runs nothing, so it is only how the message begins.
    expect(turns([typed('Idea'), phone('!important: ship it')])).toHaveLength(1);
  });

  it('ends a turn with the message that brings images, which follow the whole text', () => {
    const waiting = [
      typed('Dark mode'),
      typed('Fix this', { images: [shot] }),
      typed('And this', { images: [shot, shot] }),
      typed('Bigger icons'),
    ];
    expect(turns(waiting)).toEqual([['Dark mode', 'Fix this'], ['And this'], ['Bigger icons']]);
    expect(ownMessagesContent(nextOwnMessages(waiting)).images).toEqual([shot]);
  });

  it('keeps a turn within what the chat takes, and never holds back a long message', () => {
    const long = 'x'.repeat(50_000);
    expect(turns([typed(`a${long}`), typed(`b${long}`)])).toHaveLength(2);
    expect(turns([typed('y'.repeat(99_000)), typed('Short')])).toHaveLength(2);
  });
});

it('knows what a terminal can take', () => {
  expect(fitsTerminal(typed('Dark mode'))).toBe(true);
  expect(fitsTerminal(phone('!important'))).toBe(true);
  expect(fitsTerminal(typed('!npm test'))).toBe(false);
  expect(fitsTerminal(typed('Fix this', { images: [shot] }))).toBe(false);
});
