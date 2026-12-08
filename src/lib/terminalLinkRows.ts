// --- Joining the rows a link may span -------------------------------------------
//
// A link can run over several buffer rows in two ways. xterm soft-wraps a line
// that is too long and sets `isWrapped` on each continuation row. Agent TUIs
// (Claude Code, Codex) instead wrap their own text: they break a token too long
// for a row with a real line break and indent the rest, so xterm sees separate
// lines. These helpers rebuild the text around a row across both kinds of break
// and keep each character's buffer position, so a match maps back to cells.

import type { PrintWidths } from './terminalPrintWidths';

/** Minimal structural view of the xterm buffer API these helpers need. */
export interface TerminalBufferCell {
  getChars(): string;
  getWidth(): number;
}
export interface TerminalBufferLine {
  readonly length: number;
  readonly isWrapped: boolean;
  translateToString(trimRight?: boolean): string;
  getCell(x: number, cell?: TerminalBufferCell): TerminalBufferCell | undefined;
}
export interface TerminalBuffer {
  getLine(y: number): TerminalBufferLine | undefined;
  getNullCell(): TerminalBufferCell;
}

/** Where one character of a joined line sits: its row and cells [start, end). */
interface CharCell {
  row: number;
  start: number;
  end: number;
}

export interface JoinedLine {
  text: string;
  /** One entry per UTF-16 unit of `text`. */
  cells: CharCell[];
  /** Offsets in `text` where a row an agent broke onto begins. */
  hardBreaks: number[];
}

interface RowChars {
  text: string;
  cells: CharCell[];
  /** Length of `text` up to the last cell anything was written to. */
  contentLength: number;
}

interface Piece {
  row: number;
  /** How this row continues the row above, if it does. */
  joint?: 'soft' | 'hard';
  chars: RowChars;
}

// Cap how far we scan across joined rows, matching xterm's own guard.
const MAX_JOIN_SCAN = 2048;
// Cap how many rows one soft-wrapped line may span when reading it whole.
const MAX_WRAPPED_ROWS = 64;
// An agent that breaks a token fills the row to its wrap width, this many cells
// short of the edge: Claude Code's replies none, Codex one, Claude Code's tool
// output five (its gutter). A row ending anywhere else was word-wrapped whole.
const AGENT_WRAP_MARGINS = [0, 1, 5];
const URL_START = /^https?:\/\//i;

/** A row's text from column `from`, with the cells behind each character. */
function readRow(buffer: TerminalBuffer, row: number, from = 0): RowChars | undefined {
  const line = buffer.getLine(row);
  if (!line) return undefined;
  const reuse = buffer.getNullCell();
  const result: RowChars = { text: '', cells: [], contentLength: 0 };
  for (let x = from; x < line.length; x++) {
    const cell = line.getCell(x, reuse);
    if (!cell) break;
    const width = cell.getWidth();
    // The spacer cell behind a wide character carries nothing of its own.
    if (!width) continue;
    const chars = cell.getChars();
    result.text += chars || ' ';
    for (let i = 0; i < Math.max(chars.length, 1); i++) {
      result.cells.push({ row, start: x, end: x + width });
    }
    if (chars) result.contentLength = result.text.length;
  }
  return result;
}

/** The cells a soft-wrapped row filled: a wide character that didn't fit leaves the last one blank. */
function filledEnd(chars: RowChars, cols: number): number {
  return chars.cells[chars.contentLength - 1]?.end ?? cols;
}

/**
 * Rows `first`..`last` read as one soft-wrapped line. Cells count from the start
 * of row `first`, as if xterm had not wrapped it, so they match the width the
 * line was printed at.
 */
function readLogicalLine(
  buffer: TerminalBuffer,
  first: number,
  last: number,
): Pick<RowChars, 'text' | 'cells'> {
  const result: Pick<RowChars, 'text' | 'cells'> = { text: '', cells: [] };
  let offset = 0;
  for (let row = first; row <= last; row++) {
    const chars = readRow(buffer, row);
    if (!chars) break;
    // Like joinedLineAt: a soft wrap drops the blank a wide character skips at the edge.
    const length = row < last ? chars.contentLength : chars.text.length;
    const base = offset;
    result.text += chars.text.slice(0, length);
    for (const cell of chars.cells.slice(0, length)) {
      result.cells.push({ row, start: cell.start + base, end: cell.end + base });
    }
    offset += filledEnd(chars, buffer.getLine(row)?.length ?? 0);
  }
  return result;
}

/** The first row of the soft-wrapped line holding `row`. */
function logicalStart(buffer: TerminalBuffer, row: number): number {
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped && row - first < MAX_WRAPPED_ROWS) first--;
  return first;
}

/** The last row of the soft-wrapped line starting at `row`. */
function logicalEnd(buffer: TerminalBuffer, row: number): number {
  let last = row;
  while (buffer.getLine(last + 1)?.isWrapped && last - row < MAX_WRAPPED_ROWS) last++;
  return last;
}

/**
 * The cells left free after the soft-wrapped line ending at `row`, at each width
 * it may have been printed at. Reads rows above only when a resize reflowed it:
 * it runs for every row the join walk visits.
 */
function spaceLeft(buffer: TerminalBuffer, row: number, widths: PrintWidths): number[] {
  const chars = readRow(buffer, row);
  const cols = buffer.getLine(row)?.length ?? 0;
  const rowEnd = chars?.cells[chars.text.trimEnd().length - 1]?.end;
  if (rowEnd === undefined) return [];
  let lineEnd = rowEnd;
  for (let above = logicalStart(buffer, row); above < row; above++) {
    const filled = readRow(buffer, above);
    lineEnd += filled ? filledEnd(filled, cols) : cols;
  }
  // The row's own end counts at the current width too: narrowing to an exact
  // fraction of the printed width leaves the reflowed row at the edge.
  return [cols - rowEnd, ...widths.widthsAt(row).map((width) => width - lineEnd)];
}

/**
 * The column where row `row + 1` carries on a token an agent broke at the end of
 * row `row`, in one of two ways. An agent breaks a token too long for a row at
 * its wrap width and indents the rest. Codex also word-wraps prose after a "/" or
 * "-" inside a path, so its row stops short of the edge and the rest starts at the
 * line's own indent; that break is joined only when the next piece would not
 * have fitted on the row. A resize since may have reflowed either line over
 * several rows, so both are read whole.
 */
function hardBreakColumn(
  buffer: TerminalBuffer,
  row: number,
  widths: PrintWidths,
): number | undefined {
  if (row < 0 || buffer.getLine(row + 1)?.isWrapped !== false) return undefined;
  const brokeAtSeparator = /[/-]$/.test(readRow(buffer, row)?.text.trimEnd() ?? '');
  const free = spaceLeft(buffer, row, widths);
  const atWrapWidth = free.some((margin) => AGENT_WRAP_MARGINS.includes(margin));
  if (!atWrapWidth && !brokeAtSeparator) return undefined;
  const lower = readLogicalLine(buffer, row + 1, logicalEnd(buffer, row + 1));
  const indent = lower.text.search(/\S/);
  if (indent < 0) return undefined;
  const upper = readLogicalLine(buffer, logicalStart(buffer, row), row);
  const upperText = upper.text.trimEnd();
  // Tried only where a word starts: from every character, a long line took seconds.
  const trail = /(?<!\S)\S+$/.exec(upperText)?.[0] ?? '';
  const lead = /^\S+/.exec(lower.text.slice(indent))?.[0] ?? '';
  // Separate URLs printed one under the other stay separate.
  if (URL_START.test(lead)) return undefined;
  const leadStart = lower.cells[indent].start;
  // A wrapper moves a whole token down only when it fits on the fresh row. The
  // upper row's last token plus the next row's first one would not have fit
  // there exactly when the next row's token reaches past the column where the
  // upper token starts, so it was one token the agent broke.
  const trailStart = upper.cells[upperText.length - trail.length].start;
  const leadEnd = lower.cells[indent + lead.length - 1].end;
  if (atWrapWidth && indent > 0) return leadEnd > trailStart ? leadStart : undefined;
  // Codex keeps URLs whole, so a URL ending in a separator ended there; a lone
  // "-" or "/" is a word of its own.
  if (!/[^/-][/-]$/.test(trail) || trail.includes('://')) return undefined;
  // Up to the next place a word wrapper may break: had it fitted in the space
  // left (less Codex's one-cell margin), the wrapper would have kept it up there.
  const piece = /^[^/-]*[/-]?/.exec(lead)?.[0] ?? lead;
  const pieceWidth = lower.cells[indent + piece.length - 1].end - leadStart;
  // A width the line overflows (one the terminal soft-wrapped it at) says nothing.
  return free.some((margin) => margin >= 0 && pieceWidth >= margin) ? leadStart : undefined;
}

/** Agent breaks are joined only given the widths rows were printed at. */
type HardBreaks = PrintWidths | false;

/** Row `row` with how it continues the row above; `hardBreaks` allows agent breaks. */
function pieceAt(buffer: TerminalBuffer, row: number, hardBreaks: HardBreaks): Piece | undefined {
  const line = buffer.getLine(row);
  if (!line) return undefined;
  if (line.isWrapped) {
    const chars = readRow(buffer, row);
    return chars && { row, joint: 'soft', chars };
  }
  const from = hardBreaks ? hardBreakColumn(buffer, row - 1, hardBreaks) : undefined;
  const chars = readRow(buffer, row, from ?? 0);
  return chars && { row, joint: from === undefined ? undefined : 'hard', chars };
}

/** Whether a row has a gap in its content, which ends any token crossing it. */
function hasGap(piece: Piece): boolean {
  return /\s/.test(piece.chars.text.slice(0, piece.chars.contentLength));
}

/**
 * The rows joined to `row`. Like xterm's WebLinksAddon, the walk stops at a row
 * with a gap: no token reaches past it.
 */
function piecesAround(buffer: TerminalBuffer, row: number, hardBreaks: HardBreaks): Piece[] {
  const piece = pieceAt(buffer, row, hardBreaks);
  if (!piece) return [];
  const pieces = [piece];
  let scanned = 0;
  // A row that starts with a blank carries no token over from the row above.
  for (let top = piece; top.joint && /^\S/.test(top.chars.text) && scanned < MAX_JOIN_SCAN; ) {
    const prev = pieceAt(buffer, top.row - 1, hardBreaks);
    if (!prev) break;
    pieces.unshift(prev);
    scanned += prev.chars.text.length;
    if (hasGap(prev)) break;
    top = prev;
  }
  scanned = 0;
  for (let bottom = piece; scanned < MAX_JOIN_SCAN; ) {
    const next = pieceAt(buffer, bottom.row + 1, hardBreaks);
    if (!next?.joint) break;
    pieces.push(next);
    scanned += next.chars.text.length;
    if (hasGap(next)) break;
    bottom = next;
  }
  return pieces;
}

/**
 * The text around buffer row `row` (0-based) with its soft-wrapped rows joined,
 * and, when given the widths rows were printed at, the rows an agent broke a long
 * token across.
 */
export function joinedLineAt(
  buffer: TerminalBuffer,
  row: number,
  hardBreaks: HardBreaks,
): JoinedLine {
  const pieces = piecesAround(buffer, row, hardBreaks);
  const line: JoinedLine = { text: '', cells: [], hardBreaks: [] };
  pieces.forEach((piece, i) => {
    const { text, cells, contentLength } = piece.chars;
    // A soft wrap keeps a space written in the row's last cell, while the blank
    // cell a wide character skips at the edge goes; an agent's break keeps no blanks.
    const length = pieces[i + 1]?.joint === 'soft' ? contentLength : text.trimEnd().length;
    if (piece.joint === 'hard') line.hardBreaks.push(line.text.length);
    line.text += text.slice(0, length);
    line.cells.push(...cells.slice(0, length));
  });
  return line;
}
