import { joinedLineAt, type JoinedLine, type TerminalBuffer } from './terminalLinkRows';
import type { PrintWidths } from './terminalPrintWidths';
import { findThreadMentions, type ThreadRef } from './thread-mentions';

export interface TerminalLinkMouseEvent {
  ctrlKey: boolean;
  metaKey: boolean;
  preventDefault: () => void;
}

export interface TerminalLinkHandlerOptions {
  isMac: boolean;
  openExternal: (url: string) => Promise<void> | void;
  onOpenError?: () => void;
  requireModifier?: boolean;
}

export function normalizeHttpUrl(uri: string): string | null {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function createTerminalHttpLinkHandler(options: TerminalLinkHandlerOptions) {
  return (event: TerminalLinkMouseEvent, uri: string): void => {
    if (options.requireModifier && !(options.isMac ? event.metaKey : event.ctrlKey)) return;

    event.preventDefault();
    const url = normalizeHttpUrl(uri);
    if (!url) return;

    try {
      Promise.resolve(options.openExternal(url)).catch(() => options.onOpenError?.());
    } catch {
      options.onOpenError?.();
    }
  };
}

// --- Link detection ------------------------------------------------------------

export interface PathMatch {
  index: number;
  text: string;
}

export interface TerminalLinkRange {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

export interface TerminalLink {
  text: string;
  /** `bare`: a file name with no folder, which links only once the caller finds the file. */
  kind: 'url' | 'path' | 'bare';
  /** 1-based buffer cells, end inclusive. */
  range: TerminalLinkRange;
  /**
   * Set on a path joined across a row an agent broke, which could instead be two
   * tokens printed one under the other. Link it only if the file exists, else
   * link these: what the rows match on their own.
   */
  fallback?: TerminalLink[];
}

// Match file paths: absolute, ~/ home-relative, ./ or ../ relative, and bare
// relative with a slash. Supports @scoped packages and line:col suffixes like foo.ts:42:10.
// A file:// prefix belongs to the link; without it the match would start at the
// slashes and leave "file:" unclickable.
// A bare relative path is tried only where a word starts, not after a letter,
// digit, @ or dot (even across / and -), or right after a :line suffix. Tried at
// every letter, it rescanned a long word from each one: seconds for one line.
const PATH_REGEX =
  /(?:(?:file:\/\/(?=\/))?~?\/[\w@./-]+|\.{1,2}\/[\w@./-]+|(?=[\w@.])(?:(?<![\w@.][/-]*)|(?!\d)(?<=:\d+)|(?<=:\d+[/-]+))[\w@.][\w@./-]*\/[\w@./-]+)(?::\d+(?::\d+)?)?/g;

/** Find file-path matches within a single (already-joined) line of text. */
export function matchTerminalPaths(line: string): PathMatch[] {
  const matches: PathMatch[] = [];
  PATH_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATH_REGEX.exec(line)) !== null) {
    // Strip trailing punctuation that's not part of the path, trying only where a
    // run of it starts so that a long run of dots stays linear.
    const text = match[0].replace(/(?<![.,;:!?)])[.,;:!?)]+$/, '');
    if (!text) continue;
    // Must contain a dot (file extension) to avoid matching plain directories.
    if (!text.includes('.')) continue;
    // Windows reads `//host/share` as a network path: checking or opening one, as
    // hovering a link joined across rows does, sends the user's credentials there.
    if (terminalLinkFilePath(text).startsWith('//')) continue;
    matches.push({ index: match.index, text });
  }
  return matches;
}

// A name like notes.md with no folder: not inside a path, URL or dotfile, and
// with a letter-led extension so versions and numbers such as 1.2 stay plain.
const BARE_NAME_REGEX =
  /(?<![\w@./~-])\w[\w.-]*\.[A-Za-z][\w-]*(?::\d+(?::\d+)?)?(?![\w@/-]|\.[\w/])/g;

/** Find file names printed without a folder, which only the caller can resolve. */
export function matchBareFileNames(line: string): PathMatch[] {
  return [...line.matchAll(BARE_NAME_REGEX)].map((m) => ({ index: m.index, text: m[0] }));
}

/** The filesystem path a matched link points at, without file:// or line:col. */
export function terminalLinkFilePath(text: string): string {
  return text.replace(/^file:\/\//, '').replace(/:\d+(:\d+)?$/, '');
}

/** The line a matched link cites with a `:line` or `:line:col` suffix, if any. */
export function terminalLinkLine(text: string): number | undefined {
  const line = /:(\d+)(?::\d+)?$/.exec(text)?.[1];
  return line ? Number(line) || undefined : undefined;
}

// xterm's WebLinksAddon pattern: a URL ends before quotes, brackets and
// trailing punctuation.
const URL_REGEX = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;

function matchUrls(line: string): PathMatch[] {
  return [...line.matchAll(URL_REGEX)]
    .filter((m) => normalizeHttpUrl(m[0]))
    .map((m) => ({ index: m.index, text: m[0] }));
}

interface LineMatch extends PathMatch {
  kind: TerminalLink['kind'];
}

/** URLs, then paths and bare names outside them: `//host/a.ts` belongs to its URL. */
function matchLinks(text: string): LineMatch[] {
  const urls = matchUrls(text);
  const outsideUrls = (m: PathMatch) =>
    !urls.some((u) => m.index < u.index + u.text.length && u.index < m.index + m.text.length);
  return [
    ...urls.map((m) => ({ ...m, kind: 'url' as const })),
    ...matchTerminalPaths(text)
      .filter(outsideUrls)
      .map((m) => ({ ...m, kind: 'path' as const })),
    ...matchBareFileNames(text)
      .filter(outsideUrls)
      .map((m) => ({ ...m, kind: 'bare' as const })),
  ];
}

/** URLs and file paths in one line of text, in order; bare names need a lookup, so they're left out. */
export function matchLinkTargets(line: string): (PathMatch & { kind: 'url' | 'path' })[] {
  return matchLinks(line)
    .flatMap((m) => (m.kind === 'bare' ? [] : [{ ...m, kind: m.kind }]))
    .sort((a, b) => a.index - b.index);
}

interface FoundLink {
  link: TerminalLink;
  /** Whether the link runs across a row an agent broke onto. */
  crossesHardBreak: boolean;
}

function linksIn(line: JoinedLine): FoundLink[] {
  return matchLinks(line.text).map(({ index, text, kind }) => {
    const range = rangeIn(line, index, text.length);
    const crossesHardBreak = line.hardBreaks.some((b) => b > index && b < index + text.length);
    return { link: { text, kind, range }, crossesHardBreak };
  });
}

/** The buffer cells `length` units of `line.text` from `index` occupy. */
function rangeIn(line: JoinedLine, index: number, length: number): TerminalLinkRange {
  const first = line.cells[index];
  const last = line.cells[index + length - 1];
  return {
    start: { x: first.start + 1, y: first.row + 1 },
    end: { x: last.end, y: last.row + 1 },
  };
}

/** A mention of one of the agent's threads, which opens that task. */
export interface ThreadLink {
  text: string;
  taskId: string;
  range: TerminalLinkRange;
}

/**
 * Mentions of `threads` around buffer row `row` (0-based), across rows xterm
 * wrapped. Leaves out any that overlap `others`, the row's URL and path links,
 * so one click never means two things.
 */
export function computeThreadLinks(
  buffer: TerminalBuffer,
  row: number,
  threads: readonly ThreadRef[],
  others: readonly { range: TerminalLinkRange }[] = [],
): ThreadLink[] {
  if (!threads.length) return [];
  // shortcut: `others` still holds path candidates a later lookup rejects, so a
  // name containing a path-like part ("update docs/readme") never links; filtering
  // after the lookups would link it.
  // shortcut: rows join only where one token crosses them, so a name wrapped at
  // a space links on neither row; joining whole wrapped lines would link it.
  const line = joinedLineAt(buffer, row, false);
  return findThreadMentions(line.text, threads)
    .map(({ index, length, taskId }) => ({
      text: line.text.slice(index, index + length),
      taskId,
      range: rangeIn(line, index, length),
    }))
    .filter((link) => !others.some((other) => overlaps(other.range, link.range)));
}

function overlaps(a: TerminalLinkRange, b: TerminalLinkRange): boolean {
  const atOrBefore = (p: TerminalLinkRange['start'], q: TerminalLinkRange['start']) =>
    p.y < q.y || (p.y === q.y && p.x <= q.x);
  return atOrBefore(a.start, b.end) && atOrBefore(b.start, a.end);
}

/**
 * Clickable URLs and file paths around buffer row `row` (0-based). A link may
 * span rows, whether xterm wrapped them or an agent broke the token itself, so
 * it is clickable across every row it occupies. `widths` tells where an agent
 * broke rows, which may have been at a width from before a resize.
 */
export function computeTerminalLinks(
  buffer: TerminalBuffer,
  row: number,
  widths: PrintWidths,
): TerminalLink[] {
  const found = linksIn(joinedLineAt(buffer, row, widths));
  // A URL can't be checked, so a joined one links as is.
  // shortcut: a URL that exactly fills an agent's wrap width still joins the
  // first word of an indented row below it; knowing which agent runs would
  // narrow the widths to its own.
  const unsure = ({ link, crossesHardBreak }: FoundLink) => crossesHardBreak && link.kind !== 'url';
  if (!found.some(unsure)) return found.map(({ link }) => link);
  const apart = linksIn(joinedLineAt(buffer, row, false)).map(({ link }) => link);
  return found.map((f) =>
    unsure(f)
      ? { ...f.link, fallback: apart.filter((other) => overlaps(other.range, f.link.range)) }
      : f.link,
  );
}

/** How the caller finds the files links point at. */
export interface TerminalLinkLookups {
  /** The absolute path a matched path points at. */
  resolvePath(text: string): string;
  findBareFile(name: string): Promise<string | undefined>;
  pathExists(path: string): Promise<boolean>;
}

/** A link with what it opens: its URL, or the file's path. */
export interface TerminalLinkTarget {
  link: TerminalLink;
  target: string;
}

/** What the links open when none needs a file looked up first, else undefined. */
export function knownTerminalLinkTargets(
  links: TerminalLink[],
  resolvePath: (text: string) => string,
): TerminalLinkTarget[] | undefined {
  if (links.some((link) => link.kind === 'bare' || link.fallback)) return undefined;
  return links.map((link) => ({
    link,
    target: link.kind === 'url' ? link.text : resolvePath(link.text),
  }));
}

/**
 * What a link opens once its file is looked up. A bare name links only to a file
 * that is found, never to a guess; a name or path joined across an agent's line
 * break only if it exists, else the rows link on their own.
 */
export async function lookUpTerminalLink(
  link: TerminalLink,
  lookups: TerminalLinkLookups,
): Promise<TerminalLinkTarget[]> {
  const known = knownTerminalLinkTargets([link], lookups.resolvePath);
  if (known) return known;
  const target = await lookUpFile(link, lookups);
  if (target) return [{ link, target }];
  const found = await Promise.all(
    (link.fallback ?? []).map((other) => lookUpTerminalLink(other, lookups)),
  );
  return found.flat();
}

/** The file a path or bare name points at, if it exists. */
async function lookUpFile(
  link: TerminalLink,
  lookups: TerminalLinkLookups,
): Promise<string | undefined> {
  if (link.kind === 'bare') return lookups.findBareFile(terminalLinkFilePath(link.text));
  const target = lookups.resolvePath(link.text);
  return (await lookups.pathExists(target)) ? target : undefined;
}
