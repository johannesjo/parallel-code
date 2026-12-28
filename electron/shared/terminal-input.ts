/** Electron IPC forwards thrown errors to the renderer as text. */
export const AGENT_INPUT_WAITING_MESSAGE =
  'The agent needs your input. Check its terminal before sending another prompt.';

function isCsiTerminator(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 0x40 && code <= 0x7e;
}

function skipEscapeSequence(data: string, index: number): number {
  const kind = data[index + 1];
  // xterm sends OSC color replies and DCS capability replies through onData,
  // just like keystrokes. Their payload is not a composer draft.
  if (kind === ']' || kind === 'P') {
    for (let i = index + 2; i < data.length; i++) {
      if (data[i] === '\x07') return i;
      if (data[i] === '\x1b' && data[i + 1] === '\\') return i + 1;
    }
    return data.length - 1;
  }
  if (kind === '[' || kind === 'O') {
    let i = index + 2;
    while (i < data.length) {
      if (isCsiTerminator(data[i])) return i;
      i++;
    }
    return data.length - 1;
  }
  // Alt/Meta keys are ESC followed by one character. Consume both so word
  // navigation isn't a draft and Shift+Enter isn't mistaken for submission.
  return kind === undefined ? index : index + 1;
}

function isTerminalReport(data: string, start: number, end: number): boolean {
  const seq = data.slice(start, end + 1);
  return (
    seq === '\x1b[I' ||
    seq === '\x1b[O' ||
    seq.startsWith('\x1b]') ||
    seq.startsWith('\x1bP') ||
    // Device attributes, cursor position, status, mode and keyboard-protocol
    // replies, plus SGR mouse reports: Codex tracks every pointer move, and a
    // move over its pane must not count as a draft that blocks second-opinion delivery.
    // eslint-disable-next-line no-control-regex
    /^\x1b\[(?:[?>]?[\d;]*c|\??\d+;\d+R|\d+n|\??\d+;\d+\$y|\?\d+u|<\d+;\d+;\d+[Mm])$/.test(seq)
  );
}

export function hasTerminalUserActivity(data: string): boolean {
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === '\x1b') {
      const end = skipEscapeSequence(data, i);
      if (!isTerminalReport(data, i, end)) return true;
      i = end;
    } else if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15') {
      return true;
    } else if (ch === '\x7f') {
      return true;
    } else if (ch >= ' ') {
      return true;
    }
  }
  return false;
}

// Cursor movement, Alt word movement, editing and function keys (optionally
// modified): none can put text on an empty line. ↑/↓ are absent because
// history recall can.
// eslint-disable-next-line no-control-regex
const NON_DRAFT_KEY = /^\x1b(?:[bf]|\[(?:1;\d+)?[CDHF]|O[CDHFPQRS]|\[1;\d+[PQRS]|\[\d+(?:;\d+)?~)$/;
/** Backspace, Ctrl+U, and Ctrl+A/Ctrl+B (line start, back one character). */
const NON_DRAFT_CONTROL = new Set(['\x7f', '\x15', '\x01', '\x02']);

/**
 * Whether input may have left a draft in the agent's prompt. Unknown escape
 * sequences count, so a key encoding not listed here errs towards holding
 * back peer prompts rather than pasting into a draft.
 */
export function hasTerminalDraftActivity(data: string): boolean {
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === '\x1b') {
      // Escape, alone or before another Escape or Backspace, cannot create a draft.
      if (data[i + 1] === undefined || data[i + 1] === '\x1b' || data[i + 1] === '\x7f') continue;
      const end = skipEscapeSequence(data, i);
      const seq = data.slice(i, end + 1);
      if (!isTerminalReport(data, i, end) && !NON_DRAFT_KEY.test(seq)) return true;
      i = end;
    } else if (!NON_DRAFT_CONTROL.has(ch)) {
      return true;
    }
  }
  return false;
}

// Cursor movement (also by word), Shift+Tab, and Enter with or without modifiers.
const DRAFT_KEEPING_KEY =
  // eslint-disable-next-line no-control-regex
  /^\x1b(?:[bf\r]|\[(?:1;\d+)?[CDHF]|O[CDHF]|\[Z|\[13(?:;\d+)?u)$/;
/** Enter, and Ctrl+A/Ctrl+B/Ctrl+E/Ctrl+F (line start and end, back and forward one character). */
const DRAFT_KEEPING_CONTROL = new Set(['\r', '\x01', '\x02', '\x05', '\x06']);
/** After "\" Enter adds a line, and after "@" it picks a file, so neither Enter sends the prompt. */
const ENTER_CHANGING_TEXT = new Set(['\\', '@']);

/**
 * Whether the next Enter still sends all the text that was in the agent's prompt.
 * Any key not known to allow that counts as one that may not.
 */
export function keepsTerminalDraft(data: string): boolean {
  let inPaste = false;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === '\x1b') {
      const end = skipEscapeSequence(data, i);
      const sequence = data.slice(i, end + 1);
      if (sequence === '\x1b[200~') inPaste = true;
      else if (sequence === '\x1b[201~') inPaste = false;
      else if (!isTerminalReport(data, i, end) && !DRAFT_KEEPING_KEY.test(sequence)) return false;
      i = end;
    } else if (!inPaste) {
      const isControl = ch < ' ' || ch === '\x7f';
      if (isControl ? !DRAFT_KEEPING_CONTROL.has(ch) : ENTER_CHANGING_TEXT.has(ch)) return false;
    }
  }
  return true;
}

// Plain Enter in the kitty keyboard protocol, unmodified or with modifier 1 (none).
const KITTY_ENTER = new Set(['\x1b[13u', '\x1b[13;1u']);
// Keys after which the cursor may sit before the draft's end, or on another of
// its lines: ←, Home, Alt+B, ↑/↓ (multi-line drafts and history recall), and
// newlines that Shift+Enter or Alt+Enter insert. Ctrl+U then deletes only
// part of the draft.
// eslint-disable-next-line no-control-regex
const PARTIAL_KILL_KEY = /^\x1b(?:[b\r\n]|\[(?:1;\d+)?[ABDH]|O[ABDH]|\[[17](?:;\d+)?~|\[13;\d+u)$/;

/**
 * A button press reported by an agent that tracks the mouse (SGR encoding):
 * a click may put the cursor inside the draft. Pointer moves (+32) and the
 * wheel (+64) move no cursor.
 */
function isMousePress(sequence: string): boolean {
  // eslint-disable-next-line no-control-regex
  const press = /^\x1b\[<(\d+);\d+;\d+M$/.exec(sequence);
  return !!press && (Number(press[1]) & (32 | 64)) === 0;
}

/** What typed input says about the agent's prompt line. */
export interface TerminalDraft {
  /** Text may sit unsent in the prompt. */
  pending: boolean;
  /** Ctrl+U may leave some of that text: the cursor moved back or up, or the draft spans lines. */
  partialKill: boolean;
}

function scanTerminalInput(
  current: TerminalDraft,
  data: string,
): TerminalDraft & { submitted: boolean } {
  let { pending, partialKill } = current;
  let submitted = false;
  let inPaste = false;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === '\x1b') {
      const end = skipEscapeSequence(data, i);
      const sequence = data.slice(i, end + 1);
      if (sequence === '\x1b[200~') inPaste = true;
      else if (sequence === '\x1b[201~') inPaste = false;
      else if (!inPaste && pending && KITTY_ENTER.has(sequence)) {
        submitted = true;
        pending = false;
      } else if (PARTIAL_KILL_KEY.test(sequence) || isMousePress(sequence)) partialKill = true;
      i = end;
    } else if (inPaste) {
      // Newlines inside bracketed paste insert text; only a later Enter submits.
      pending = true;
      if (ch === '\r' || ch === '\n') partialKill = true;
    } else if (ch === '\r' || ch === '\n' || ch === '\x03') {
      if (pending && (ch === '\r' || ch === '\n')) submitted = true;
      pending = false;
    } else if (ch === '\x15') {
      if (!partialKill) pending = false;
    } else if (ch === '\x01' || ch === '\x02') {
      partialKill = true;
    } else if (ch === '\x7f') {
      // Backspace: can't know if line is now empty without a char counter; leave pending unchanged.
    } else if (ch >= ' ') {
      pending = true;
    }
  }
  // Only a draft has a part to leave behind.
  return { pending, partialKill: pending && partialKill, submitted };
}

/** Whether `data` leaves a draft pending, when no earlier key moved the cursor. */
export function nextTerminalInputPending(currentPending: boolean, data: string): boolean {
  return scanTerminalInput({ pending: currentPending, partialKill: false }, data).pending;
}

/** Whether input sends a draft to the agent. The draft may be typed in the same
 *  chunk as its Enter: the phone and pasted text arrive that way. */
export function submitsTerminalDraft(currentPending: boolean, data: string): boolean {
  return scanTerminalInput({ pending: currentPending, partialKill: false }, data).submitted;
}

/** Whether `data` sends a draft, and what draft remains after it. */
export function followTerminalDraft(
  current: TerminalDraft,
  data: string,
): TerminalDraft & { submitted: boolean } {
  // History recall can populate a draft without printable input. Cursor,
  // editing and function keys, Escape and Backspace preserve a draft but
  // cannot create one on an empty line.
  const draftActivity = hasTerminalUserActivity(data) && hasTerminalDraftActivity(data);
  const { submitted } = scanTerminalInput(current, data);
  const after = scanTerminalInput(
    { pending: current.pending || draftActivity, partialKill: current.partialKill },
    data,
  );
  return { submitted, pending: after.pending, partialKill: after.partialKill };
}
