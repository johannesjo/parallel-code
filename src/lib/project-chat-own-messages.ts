// Which of the user's waiting messages Project chat gets in its next turn. All that can go
// together do, so it reads the ideas typed while it worked at once and can group them,
// rather than answering them one turn at a time.

import type { ChatImage } from '../../electron/shared/agent-chat-types';
import { appMessageLabel } from './project-chat-app-messages';
import {
  isOwnMessage,
  ownCommand,
  ownImages,
  type OwnMessage,
  type ProjectChatOutboxItem,
} from './project-chat-outbox';

/** Characters of the user's in one turn. The chat takes 100,000, and the project memory and
 *  the canvas text may follow them. */
const TURN_CHARS = 80_000;
const BETWEEN = '\n\n';

/** A command or skill, which only counts at the start of a message, or text that reads as
 *  the app's own, which would hide what follows it behind the app's label. */
function goesAlone(item: OwnMessage): boolean {
  return (
    /^[/$]/.test(item.text) ||
    ownCommand(item) !== undefined ||
    appMessageLabel(item.text) !== undefined
  );
}

/** What a terminal can take: it has no way in for images, and runs `!` only when typed. */
export function fitsTerminal(item: OwnMessage): boolean {
  return !ownImages(item).length && ownCommand(item) === undefined;
}

/** The user's messages for the next turn, oldest first, skipping those that are held. */
export function nextOwnMessages(items: readonly ProjectChatOutboxItem[]): OwnMessage[] {
  const turn: OwnMessage[] = [];
  let length = 0;
  for (const item of items) {
    if (!isOwnMessage(item) || item.held) continue;
    if (turn.length && (goesAlone(item) || length + item.text.length > TURN_CHARS)) break;
    turn.push(item);
    length += item.text.length + BETWEEN.length;
    // Images follow the whole text, so one that brings some goes last: right before them.
    if (goesAlone(item) || ownImages(item).length) break;
  }
  return turn;
}

/** One turn's messages as Project chat gets them. */
export function ownMessagesContent(turn: readonly OwnMessage[]): {
  text: string;
  images: ChatImage[];
} {
  return {
    text: turn.map((item) => item.text).join(BETWEEN),
    images: turn.flatMap(ownImages),
  };
}
