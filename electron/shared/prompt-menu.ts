/**
 * Reads the numbered choice dialog an agent's terminal shows (Claude Code's
 * permission and question dialogs, Codex approvals, Gemini's radio lists), so
 * the board can offer the same choices without opening the task. Pure: works
 * on the visible screen text, one row per line, as the main-process mirror
 * reports it.
 */

/** One choice in the dialog. */
export interface PromptMenuOption {
  /** The number the dialog shows, 1-based. */
  n: number;
  /** The option's text without its key hint, e.g. `Yes, proceed`. */
  label: string;
  /** The description or wrapped text on the rows below the option, if any. */
  detail?: string;
  /** What to type to pick it: the dialog's own key hint, else the number. */
  key: string;
  /** Picking it asks for typed instructions next ("tell Claude what to do differently"). */
  typed: boolean;
}

export interface PromptMenu {
  /** The dialog's text above the choices, borders removed; blank rows collapsed. */
  body: string[];
  options: PromptMenuOption[];
  /**
   * Part of the dialog is not on the screen: its top, so `body` is only its last rows,
   * or lines the agent left out itself. A choice must not be offered then: what it
   * approves may be in the part that is missing.
   */
  cut?: true;
}

/** What an agent's screen asks right now, for the board's peek. */
export interface AgentPromptPeek {
  /** The choice dialog on screen, or null when none waits. */
  menu: PromptMenu | null;
  /** The screen's last non-blank rows, for agents that ask without a dialog. */
  tail: string[];
}

export const ESC = '\x1b';
const CUT_BODY_LINES = 12;
// Gemini marks the selected radio option with ●; elsewhere ● is an output bullet,
// so it only counts before a number.
const OPTION_LINE = /^(?:[❯›●]\s*)?(\d+)\.\s+(.+)$/;
/** All of an option's row before its label. */
const OPTION_INDENT = /^\s*(?:[❯›●]\s*)?\d+\.\s+/;
const CURSOR_OPTION = /^[❯›●]\s*\d+\.\s/;
/** An input prompt back below the choices means they are history, already answered. */
const INPUT_PROMPT = /^[❯›](?!\s*\d+\.)/;
/** Claude's top edge. From the first column, where nothing inside the dialog starts. */
const TOP_RULE = /^[─━═]{3,}\s*$/;
const BOX_TOP = /^\s*[╭┌][─━]+[╮┐]\s*$/;
const IN_BOX = /^\s*[│┃|]/;
/** What agents write in place of lines they leave out: `[… 34 lines]`, `... 48 hidden`, `… +12 lines`. */
const LEFT_OUT = /(?:…|\.\.\.)\s*(?:first |last |\+)?\d+ (?:lines?|hidden)\b/;
/**
 * Codex draws no edge: its dialogs start with a heading. An approval has its cursor in the
 * first column and a form has it further in, so that a command with a line such as
 * `Question 1/2` is not taken to start there.
 */
const CODEX_CURSOR = /^(\s*)›/;
const CODEX_APPROVAL =
  /^\s*(?:Would you like to (?:run|make|grant|send)\b|Do you want to approve\b|Implement this plan\?)/;
const CODEX_FORM =
  /^\s*(?:(?:Field|Question) \d+\/\d+(?: \(.*unanswered\).*)?\s*$|Submit with unanswered questions\?)/;
const KEY_HINT = /\s*\((esc|[a-z])\)$/i;
/** How agents word a decline that goes on, so it can wrap. A bare "No" is whole: below it is a description. */
const DECLINE = /^no,/i;
/** The choice Claude adds to its questions, whose other choices have descriptions. */
const OWN_ANSWER = /^type something\b/i;
const TYPED_OPTION = /\bwhat to do differently\b|\btype something\b/i;

/** The row without a surrounding box border (`│ … │`) and outer spaces. */
function unbox(line: string): string {
  return line
    .replace(/^\s*[│┃|]\s?/, '')
    .replace(/\s?[│┃|]\s*$/, '')
    .trim();
}

interface RawOption {
  n: number;
  text: string;
  detail: string[];
}

type WrapRule = (raw: RawOption) => boolean;

/**
 * Tells whether the rows below an option are its own text, wrapped. Otherwise they may be
 * a description, which looks the same but must name no key. Codex's approvals have none, nor
 * do the declines of other permission dialogs; the choices of a question or a form do.
 */
function wrapRule(options: RawOption[], cursorLine: string): WrapRule {
  const codex = CODEX_CURSOR.exec(cursorLine);
  if (codex) return () => !codex[1];
  if (options.some((o) => OWN_ANSWER.test(o.text))) return () => false;
  return (raw) => DECLINE.test(raw.text);
}

/** The option with its key hint, if any, taken out of its text. */
function takeHint(raw: RawOption, isWrapped: WrapRule): { raw: RawOption; hint?: string } {
  const end = isWrapped(raw) ? raw.detail.join(' ') : '';
  const wrapped = KEY_HINT.exec(end)?.[1];
  if (wrapped) {
    const rest = end.replace(KEY_HINT, '');
    return { raw: { ...raw, detail: rest ? [rest] : [] }, hint: wrapped.toLowerCase() };
  }
  const hint = KEY_HINT.exec(raw.text)?.[1]?.toLowerCase();
  return hint ? { raw: { ...raw, text: raw.text.replace(KEY_HINT, '') }, hint } : { raw };
}

/**
 * A letter is a key only when every choice names one, as Codex's do. Otherwise a
 * bracketed letter is part of the label ("Use plan (b)"); only (esc) is a key.
 */
function toOptions(raws: RawOption[], isWrapped: WrapRule): PromptMenuOption[] {
  const taken = raws.map((raw) => takeHint(raw, isWrapped));
  const letterKeys = taken.every(({ hint }) => hint);
  return taken.map(({ raw, hint }, i) => {
    const isKey = hint !== undefined && (hint === 'esc' || letterKeys);
    const { n, text, detail: rows } = isKey ? raw : (raws[i] ?? raw);
    const label = text.trim();
    const detail = rows.join(' ');
    const key = !isKey ? String(n) : hint === 'esc' ? ESC : hint;
    const typed = TYPED_OPTION.test(isWrapped(raw) ? `${label} ${detail}` : label);
    return { n, label, key, typed, ...(detail ? { detail } : {}) };
  });
}

/** The dialog's first row, or -1 when its top is not on the screen. */
function dialogStart(lines: string[], firstOption: number, cursorRow: number): number {
  const above = lines.slice(0, firstOption);
  const codex = CODEX_CURSOR.exec(lines[cursorRow] ?? '');
  if (codex) {
    const heading = codex[1] ? CODEX_FORM : CODEX_APPROVAL;
    // The topmost one, so a command that contains such a line hides nothing above it.
    return above.findIndex((line) => heading.test(line));
  }
  const edge = IN_BOX.test(lines[firstOption] ?? '') ? BOX_TOP : TOP_RULE;
  for (let i = above.length - 1; i >= 0; i--) if (edge.test(above[i] ?? '')) return i + 1;
  return -1;
}

/**
 * The rows right below the last option that belong to it. Agents indent those to its
 * label and hints like "Esc to cancel" less. A hint indented as far is kept too: an extra
 * row does no harm, a missing one can hide what the choice approves.
 */
function lastOptionRest(lines: string[], lastOption: number): string[] {
  // A box border still takes up its column.
  const inset = (line = '') => line.replace(/^(\s*)[│┃|]/, '$1 ');
  const labelColumn = OPTION_INDENT.exec(inset(lines[lastOption]))?.[0].length ?? 0;
  const below = lines.slice(lastOption + 1);
  const end = below.findIndex((line) => !unbox(line) || inset(line).search(/\S/) < labelColumn);
  return below.slice(0, end < 0 ? undefined : end).map(unbox);
}

/** The dialog's text without blank rows at its ends; one keeps paragraphs apart, more say nothing. */
function tidy(rows: string[]): string[] {
  const text = rows.filter((row, i) => row || rows[i - 1]);
  if (!text[text.length - 1]) text.pop();
  return text;
}

/**
 * The dialog on screen, or null when no choice dialog is waiting: no option
 * has the selection cursor, or the input prompt is back below the choices.
 * Option text wrapped onto following rows is joined back up.
 */
export function parsePromptMenu(screen: string): PromptMenu | null {
  const lines = screen.split(/\r?\n/);
  const rows = lines.map(unbox);
  // Older lib target: no findLastIndex.
  let cursorRow = -1;
  rows.forEach((row, i) => {
    if (CURSOR_OPTION.test(row)) cursorRow = i;
  });
  if (cursorRow < 0) return null;
  if (rows.slice(cursorRow + 1).some((row) => INPUT_PROMPT.test(row))) return null;
  // Walk up to option 1, then down through consecutive numbers.
  let first = cursorRow;
  for (let i = cursorRow; i >= 0; i--) {
    const match = OPTION_LINE.exec(rows[i] ?? '');
    if (match) {
      first = i;
      if (match[1] === '1') break;
    } else if (!rows[i]) break;
  }
  const options: RawOption[] = [];
  let last = first;
  // Rows between two options are the first one's description or wrapped text. Below
  // the last option there may be hints as well, so `lastOptionRest` sorts those rows.
  let between: string[] = [];
  for (let i = first; i < rows.length; i++) {
    const row = rows[i] ?? '';
    const match = OPTION_LINE.exec(row);
    if (match && Number(match[1]) === options.length + 1) {
      options[options.length - 1]?.detail.push(...between);
      between = [];
      options.push({ n: Number(match[1]), text: match[2] ?? '', detail: [] });
      last = i;
    } else if (row) between.push(row);
    else if (i > cursorRow) break;
  }
  if (options[0]?.n !== 1) return null;
  options[options.length - 1]?.detail.push(...lastOptionRest(lines, last));
  const start = dialogStart(lines, first, cursorRow);
  const body = tidy(rows.slice(Math.max(start, 0), first));
  // Joined, since the note wraps in a narrow terminal.
  const cut = start < 0 || LEFT_OUT.test(body.join(' '));
  return {
    body: start < 0 ? tidy(body.slice(-CUT_BODY_LINES)) : body,
    options: toOptions(options, wrapRule(options, lines[cursorRow] ?? '')),
    ...(cut && { cut }),
  };
}

/** What the user saw of a dialog: enough to tell it apart from the next one. */
export interface PromptMenuSeen {
  body: readonly string[];
  labels: readonly string[];
  /** Each option's detail as `unwrapped` leaves it, empty for one without. For comparing only. */
  details: readonly string[];
}

/**
 * A detail without what a resize alone changes: where its rows break, which may be inside
 * a word, and the length of a rule drawn between two options.
 */
const unwrapped = (detail = '') => detail.replace(/[\s─━═]+/g, '');

export function seenPromptMenu(menu: PromptMenu): PromptMenuSeen {
  return {
    body: menu.body,
    labels: menu.options.map((option) => option.label),
    details: menu.options.map((option) => unwrapped(option.detail)),
  };
}

const sameLines = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((line, i) => line === b[i]);

/**
 * True when `menu` is the dialog the user saw. The question counts as well as
 * the choices: Claude asks about each command with the same three options. So does
 * a choice's detail: it can name the folder that a lasting permission covers.
 */
export function samePromptMenu(menu: PromptMenu, seen: PromptMenuSeen): boolean {
  const now = seenPromptMenu(menu);
  return (
    sameLines(now.body, seen.body) &&
    sameLines(now.labels, seen.labels) &&
    sameLines(now.details, seen.details)
  );
}
