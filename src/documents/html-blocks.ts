/**
 * A whole HTML page as element blocks. The innermost block-level elements of
 * <body> (a paragraph, a heading, a list item, a table; not the <main>, <div>
 * or list around them) are the unit of selection and change marking, the way
 * markdown's top-level tokens are, and each carries its source line range so
 * scope, quotes and anchors work unchanged. The page's markup is kept whole,
 * with the blocks marked in place, so its own layout and stylesheet still
 * apply when it is shown inline.
 */
import DOMPurify from 'dompurify';
import { SANITIZE_UNTRUSTED } from '../lib/sanitize';
import {
  defaultTreeAdapter,
  html as htmlSpec,
  parse,
  serialize,
  serializeOuter,
  type DefaultTreeAdapterMap,
} from 'parse5';
import type { DocumentBlock } from './markdown-blocks';

type Node = DefaultTreeAdapterMap['node'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];
type Element = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

export interface HtmlDocumentRender {
  blocks: DocumentBlock[];
  /** The page's <style> contents in document order; the viewer scopes them. */
  stylesheet: string;
  /**
   * The body's sanitized markup with every block carrying `data-block-index`
   * and the `doc-block` class, for rendering the page as one piece.
   */
  html: string;
}

const HEADING_RE = /^h([1-6])$/;
/** Page machinery rather than content: never a block of its own. */
const SKIPPED_TAGS = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'title']);
/** Elements that group blocks; one of these holding block children is structure, not a block. */
const WRAPPER_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'center',
  'details',
  'dialog',
  'div',
  'fieldset',
  'footer',
  'form',
  'header',
  'hgroup',
  'main',
  'nav',
  'section',
]);
/** Elements that make their parent a wrapper rather than a block of inline content. */
const BLOCK_TAGS = new Set([
  ...WRAPPER_TAGS,
  'canvas',
  'dl',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'ol',
  'p',
  'picture',
  'pre',
  'svg',
  'table',
  'ul',
  'video',
]);
const LIST_TAGS = new Set(['ol', 'ul']);
const ITEM_TAGS = new Set(['li']);

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

function isText(node: Node): node is TextNode {
  return node.nodeName === '#text';
}

function isComment(node: Node): node is DefaultTreeAdapterMap['commentNode'] {
  return node.nodeName === '#comment';
}

function childNodes(node: Node): Node[] {
  return 'childNodes' in node ? (node as ParentNode).childNodes : [];
}

function findChild(node: Node, tagName: string): Element | undefined {
  return childNodes(node).find((c): c is Element => isElement(c) && c.tagName === tagName);
}

function textOf(node: Node): string {
  if (isText(node)) return node.value;
  return childNodes(node).map(textOf).join('');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** Source lines of a node, trimmed of the surrounding whitespace parse5 keeps. */
function sourceLines(
  node: Node,
  source: string,
  fallbackLine: number,
): Pick<DocumentBlock, 'startLine' | 'endLine' | 'raw' | 'startOffset' | 'endOffset'> {
  const loc = node.sourceCodeLocation;
  if (!loc) return { startLine: fallbackLine, endLine: fallbackLine, raw: '' };
  const full = source.slice(loc.startOffset, loc.endOffset);
  const raw = full.trim();
  const startLine =
    loc.startLine + countNewlines(full.slice(0, full.length - full.trimStart().length));
  const startOffset = loc.startOffset + full.length - full.trimStart().length;
  return {
    startLine,
    endLine: startLine + countNewlines(raw),
    raw,
    startOffset,
    endOffset: startOffset + raw.length,
  };
}

function blockFor(
  node: Node,
  source: string,
  index: number,
  fallbackLine: number,
): DocumentBlock | null {
  if (isElement(node)) {
    if (SKIPPED_TAGS.has(node.tagName)) return null;
    const block: DocumentBlock = {
      index,
      type: node.tagName,
      ...sourceLines(node, source, fallbackLine),
      html: DOMPurify.sanitize(serializeOuter(node), SANITIZE_UNTRUSTED),
    };
    const heading = HEADING_RE.exec(node.tagName);
    if (heading) {
      block.headingLevel = Number(heading[1]);
      block.headingText = textOf(node).trim();
    }
    return block;
  }
  if (isText(node) && node.value.trim()) {
    return {
      index,
      type: 'text',
      ...sourceLines(node, source, fallbackLine),
      html: escapeHtml(node.value.trim()),
    };
  }
  return null;
}

/** The children that make an element structure to look through; none for an element that is always a block. */
function innerBlockTags(tagName: string): ReadonlySet<string> | undefined {
  // A list is looked through so each item can be marked on its own; an item is
  // a block unless it nests a list, whose items must be markable too.
  if (LIST_TAGS.has(tagName)) return ITEM_TAGS;
  if (tagName === 'li') return LIST_TAGS;
  return WRAPPER_TAGS.has(tagName) ? BLOCK_TAGS : undefined;
}

/** A wrapper is structure to look through; anything else is a block. */
function isWrapper(node: Element): boolean {
  const inner = innerBlockTags(node.tagName);
  return !!inner && node.childNodes.some((c) => isElement(c) && inner.has(c.tagName));
}

const holdsContent = (node: Node): boolean =>
  isElement(node) || (isText(node) && node.value.trim() !== '');
/** Whether a node sits in a parent (everything but the document itself). */
const isChildNode = (node: Node): node is ChildNode => 'parentNode' in node;

/**
 * One block for a run of inline nodes: the node itself, or a span put around
 * them all and given their source range. Whitespace and comments at either
 * end stay outside; a run of nothing else is no block.
 */
function inlineRun(nodes: ChildNode[]): Node | null {
  const kept = nodes.slice(nodes.findIndex(holdsContent), nodes.findLastIndex(holdsContent) + 1);
  const [first] = kept;
  const last = kept[kept.length - 1];
  if (!first?.parentNode || kept.length === 1) return first ?? null;
  const span = defaultTreeAdapter.createElement('span', htmlSpec.NS.HTML, []);
  defaultTreeAdapter.insertBefore(first.parentNode, span, first);
  for (const node of kept) {
    defaultTreeAdapter.detachNode(node);
    defaultTreeAdapter.appendChild(span, node);
  }
  const from = first.sourceCodeLocation;
  const to = last.sourceCodeLocation;
  if (from && to) {
    const { startLine, startCol, startOffset } = from;
    const { endLine, endCol, endOffset } = to;
    span.sourceCodeLocation = { startLine, startCol, startOffset, endLine, endCol, endOffset };
  }
  return span;
}

/**
 * The innermost block-level nodes under `parent`, in document order. Page
 * machinery met on the way is detached so it never reaches the rendered
 * markup; its styles were collected before. The text of an item around its
 * nested list is one block, however many tags it is written with.
 */
function collectLeaves(parent: Node, out: Node[]): void {
  const run: ChildNode[] | null = isElement(parent) && parent.tagName === 'li' ? [] : null;
  const flush = () => {
    const leaf = run?.length ? inlineRun(run.splice(0)) : null;
    if (leaf) out.push(leaf);
  };
  for (const child of [...childNodes(parent)]) {
    const isBlock = isElement(child) && BLOCK_TAGS.has(child.tagName);
    if (isElement(child) && SKIPPED_TAGS.has(child.tagName)) defaultTreeAdapter.detachNode(child);
    else if (run && !isBlock && isChildNode(child)) run.push(child);
    else {
      flush();
      if (isElement(child) && isWrapper(child)) collectLeaves(child, out);
      else out.push(child);
    }
  }
  flush();
}

/** Marks a block in the tree so the rendered page carries its index. */
function markBlock(node: Node, index: number): void {
  const attrs = [
    { name: 'data-block-index', value: String(index) },
    { name: 'class', value: 'doc-block' },
  ];
  if (isElement(node)) {
    const cls = node.attrs.find((a) => a.name === 'class');
    if (cls) cls.value = `${cls.value} doc-block`;
    node.attrs.push(...attrs.filter((a) => a.name !== 'class' || !cls));
    return;
  }
  // Bare text has nowhere to hang an attribute; a span changes nothing inline.
  if (!isText(node) || !node.parentNode) return;
  const span = defaultTreeAdapter.createElement('span', htmlSpec.NS.HTML, attrs);
  defaultTreeAdapter.insertBefore(node.parentNode, span, node);
  defaultTreeAdapter.detachNode(node);
  defaultTreeAdapter.appendChild(span, node);
}

function collectStyles(node: Node, out: string[]): void {
  if (isElement(node) && node.tagName === 'template') return;
  if (isElement(node) && node.tagName === 'style') {
    out.push(textOf(node).trim());
    return;
  }
  for (const child of childNodes(node)) collectStyles(child, out);
}

/** Embedded data shorter than this parses quickly enough as it is. */
const LONG_RUN_MIN = 1024;
/**
 * A long base64 run: an embedded image or font, in a `data:` URL or a
 * script's string. Its characters are ones parse5 keeps verbatim in an
 * attribute, text, comment or script alike, so the run comes back unchanged
 * wherever it sat.
 */
// Never right after `&`, `#`, `<`, `/` or `-`: there the run would be part of
// a character reference, a tag name or an attribute name, which parse5 reads
// rather than keeps.
const LONG_RUN_RE = new RegExp(`(?<![&#<\\-A-Za-z0-9+/])[A-Za-z0-9+/]{${LONG_RUN_MIN},}`, 'g');
/** Private-use character around a placeholder's number; pages almost never contain one. */
const MARK = '\uE000';
const PLACEHOLDER_RE = new RegExp(`${MARK}(\\d+)${MARK}`, 'g');

interface ShortenedSource {
  text: string;
  runs: string[];
  /** Where each placeholder starts in `text`, and how much shorter it is than its run. */
  cuts: { at: number; saved: number }[];
}

/**
 * parse5 reads about 10 MB a second, so a page carrying megabytes of embedded
 * images froze the window for half a second on every render. Those runs are
 * swapped for short placeholders before parsing and put back after.
 *
 * shortcut: a run that is a whole attribute name (never in a real page) loses
 * that attribute.
 */
function shortenLongRuns(source: string): ShortenedSource {
  const runs: string[] = [];
  const cuts: ShortenedSource['cuts'] = [];
  if (source.includes(MARK)) return { text: source, runs, cuts };
  let saved = 0;
  const text = source.replace(LONG_RUN_RE, (run: string, offset: number) => {
    const placeholder = `${MARK}${runs.length}${MARK}`;
    cuts.push({ at: offset - saved, saved: run.length - placeholder.length });
    saved += run.length - placeholder.length;
    runs.push(run);
    return placeholder;
  });
  return { text, runs, cuts };
}

/** Puts the runs back and moves each node's offsets to the original source. */
function restoreLongRuns(node: Node, shortened: ShortenedSource): void {
  const { runs, cuts } = shortened;
  const restore = (value: string) =>
    value.includes(MARK) ? value.replace(PLACEHOLDER_RE, (m, i: string) => runs[+i] ?? m) : value;
  // A node never starts or ends inside a placeholder, so every cut before an offset counts.
  const toSource = (offset: number) =>
    cuts.reduce((at, cut) => (cut.at < offset ? at + cut.saved : at), offset);
  const visit = (n: Node): void => {
    // Only the node's own offsets are read later; its tag and attribute locations stay as parsed.
    const loc = n.sourceCodeLocation;
    if (loc) {
      loc.startOffset = toSource(loc.startOffset);
      loc.endOffset = toSource(loc.endOffset);
    }
    if (isText(n)) n.value = restore(n.value);
    if (isComment(n)) n.data = restore(n.data);
    if (isElement(n)) {
      for (const attr of n.attrs) attr.value = restore(attr.value);
      if (n.tagName === 'template')
        visit(defaultTreeAdapter.getTemplateContent(n as DefaultTreeAdapterMap['template']));
    }
    childNodes(n).forEach(visit);
  };
  visit(node);
}

/** parse5's tree of `source` with source offsets, read without its embedded data's cost. */
function parseWithLocations(source: string): DefaultTreeAdapterMap['document'] {
  const shortened = shortenLongRuns(source);
  const document = parse(shortened.text, { sourceCodeLocationInfo: true });
  if (shortened.runs.length > 0) restoreLongRuns(document, shortened);
  return document;
}

/**
 * Splits a page into blocks, one per innermost block-level element (or run of
 * bare text), each sanitized like a markdown block, and returns the body's
 * markup with the blocks marked in place. Scripts never reach the DOM; <link>
 * stylesheets are not followed.
 */
export function renderHtmlBlocks(source: string): HtmlDocumentRender {
  const document = parseWithLocations(source);
  const styles: string[] = [];
  collectStyles(document, styles);
  const html = findChild(document, 'html');
  const body = html && findChild(html, 'body');
  const leaves: Node[] = [];
  if (body) collectLeaves(body, leaves);
  const blocks: DocumentBlock[] = [];
  let line = 1;
  for (const node of leaves) {
    const block = blockFor(node, source, blocks.length, line);
    if (!block) continue;
    line = block.endLine;
    blocks.push(block);
    markBlock(node, block.index);
  }
  return {
    blocks,
    stylesheet: styles.filter(Boolean).join('\n'),
    // A <style> nested inside a block would escape the scoped stylesheet.
    html: body ? DOMPurify.sanitize(serialize(body), SANITIZE_UNTRUSTED) : '',
  };
}

/** At-rules that are global by name and so cannot sit inside @scope. */
const GLOBAL_AT_RULES = ['@font-face', '@keyframes', '@-webkit-keyframes'];
/**
 * `html`, `:root` and `body` where a selector can start or continue. `:root`
 * belongs here with the rest: a page keeps its custom properties there, and
 * dropped they take every colour and size defined with them along.
 */
const ROOT_SELECTOR_RE = /(^|[\s,>+~{};])(?::root|html|body)(?=[\s,>+~{.#[:/]|$)/g;

/** CSS "ident code point": a letter, digit, `_`, `-` or anything past ASCII. */
const NAME_CHAR_RE = /[\w\-\u0080-￿]/;
/** CSS "ident-start code point": a letter, `_` or anything past ASCII. */
const NAME_START_RE = /[a-zA-Z_\u0080-￿]/;
const DIGIT_RE = /[0-9]/;
const HEX_DIGIT_RE = /[0-9a-fA-F]/;
const WHITESPACE_RE = /[ \t\n]/;
/** Beside these a space adds nothing: a space already, or what separates selectors and blocks. */
const SPACE_BEFORE_RE = /[\s{};,>+~(]/;
const SPACE_AFTER_RE = /[\s{};,>+~)]/;

const isNameChar = (c: string | undefined) => c !== undefined && NAME_CHAR_RE.test(c);
const isDigit = (c: string | undefined) => c !== undefined && DIGIT_RE.test(c);

/**
 * Index just past the escape whose backslash is at `i`: the character after
 * it, or up to six hex digits and one whitespace character after them, which
 * may be a newline.
 */
function escapeEnd(css: string, i: number): number {
  let j = i + 1;
  if (!HEX_DIGIT_RE.test(css[j] ?? '')) return Math.min(j + 1, css.length);
  for (let digits = 0; digits < 6 && HEX_DIGIT_RE.test(css[j] ?? ''); digits++) j++;
  return WHITESPACE_RE.test(css[j] ?? '') ? j + 1 : j;
}

/** A backslash that escapes what follows: anything but a newline or the end. */
function isEscape(css: string, i: number): boolean {
  return css[i] === '\\' && i + 1 < css.length && css[i + 1] !== '\n';
}

/** CSS "would start an ident sequence". */
function startsIdent(css: string, i: number): boolean {
  const c = css[i];
  if (c === '-') {
    const next = css[i + 1];
    return next === '-' || (next !== undefined && NAME_START_RE.test(next)) || isEscape(css, i + 1);
  }
  return (c !== undefined && NAME_START_RE.test(c)) || isEscape(css, i);
}

/** CSS "would start a number". */
function startsNumber(css: string, i: number): boolean {
  const c = css[i];
  if (c === '+' || c === '-')
    return isDigit(css[i + 1]) || (css[i + 1] === '.' && isDigit(css[i + 2]));
  return c === '.' ? isDigit(css[i + 1]) : isDigit(c);
}

/** Index just past a number's sign, digits, fraction and exponent. */
function numberEnd(css: string, i: number): number {
  let j = css[i] === '+' || css[i] === '-' ? i + 1 : i;
  while (isDigit(css[j])) j++;
  if (css[j] === '.' && isDigit(css[j + 1])) for (j++; isDigit(css[j]); ) j++;
  if (css[j] === 'e' || css[j] === 'E') {
    const sign = css[j + 1] === '+' || css[j + 1] === '-' ? 1 : 0;
    if (isDigit(css[j + 1 + sign])) for (j += 1 + sign; isDigit(css[j]); ) j++;
  }
  return j;
}

/** An ident sequence starting at `i`: where it ends, and its value with escapes resolved. */
function readIdent(css: string, i: number): { end: number; value: string } {
  let value = '';
  let j = i;
  for (;;) {
    if (isNameChar(css[j])) {
      value += css[j++];
    } else if (isEscape(css, j)) {
      j++;
      if (HEX_DIGIT_RE.test(css[j])) {
        let hex = '';
        while (hex.length < 6 && j < css.length && HEX_DIGIT_RE.test(css[j])) hex += css[j++];
        if (j < css.length && WHITESPACE_RE.test(css[j])) j++;
        const code = parseInt(hex, 16);
        const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
        value += valid ? String.fromCodePoint(code) : '�';
      } else {
        value += css[j++];
      }
    } else {
      return { end: j, value };
    }
  }
}

/**
 * `css` without its comments, and a mask of that text at the same length in
 * which every string, escape and unquoted `url(...)` is blanked. The braces
 * left in the mask are the ones the browser reads as blocks: the `{` of
 * `content: "{"`, of `a\{` or of `url({)` opens nothing, and counted as if it
 * did, it would let the browser close the `@scope` wrapper early.
 *
 * So the tokens are formed as the browser forms them. Newlines are first
 * normalized the way it does (a form feed is one too, and ends a string), and
 * a hex escape in a string takes the whitespace after it, even the newline
 * that would otherwise end the string. A comment becomes a space where one
 * already stands beside it, or a separator does, and an empty comment
 * elsewhere: either keeps the tokens on either side apart as the comment did,
 * where deleting it would join `url` and `(` into a `url(` the browser never
 * saw, and a space would join `.a` and `.b` as descendants. `url(` counts only
 * as a whole identifier,
 * which may be written with escapes (`u\rl(`, `\75 rl(`), and never as the
 * unit of a number (`1url(`), a hash or an at-keyword.
 */
function maskCssLiterals(source: string): { text: string; mask: string } {
  const css = source.replace(/\r\n?|\f/g, '\n').replace(/\0/g, '�');
  let text = '';
  let mask = '';
  /** A string or url: its text kept, all of it blanked in the mask. */
  const literal = (from: number, to: number): number => {
    const end = Math.min(to, css.length);
    text += css.slice(from, end);
    mask += ' '.repeat(end - from);
    return end;
  };
  /** An identifier, number, hash or at-keyword: an escaped brace or `;` in it is blanked. */
  const word = (from: number, to: number): number => {
    const chunk = css.slice(from, to);
    text += chunk;
    mask += chunk.replace(/[{};]/g, ' ');
    return to;
  };
  for (let i = 0; i < css.length; ) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      i = close < 0 ? css.length : close + 2;
      const before = text[text.length - 1];
      const after = css[i];
      const gap =
        before === undefined ||
        after === undefined ||
        SPACE_BEFORE_RE.test(before) ||
        SPACE_AFTER_RE.test(after)
          ? ' '
          : '/**/';
      text += gap;
      mask += ' '.repeat(gap.length);
    } else if (c === '"' || c === "'") {
      // A string ends at its quote, or unclosed at the end of the line.
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== '\n')
        j = css[j] === '\\' ? escapeEnd(css, j) : j + 1;
      i = literal(i, css[j] === c ? j + 1 : j);
    } else if (css.startsWith('<!--', i) || css.startsWith('-->', i)) {
      // HTML comment delimiters are tokens of their own, never part of a name.
      i = word(i, i + (c === '<' ? 4 : 3));
    } else if (startsNumber(css, i)) {
      const end = numberEnd(css, i);
      i = word(i, startsIdent(css, end) ? readIdent(css, end).end : end);
    } else if ((c === '@' || c === '#') && (isNameChar(css[i + 1]) || isEscape(css, i + 1))) {
      i = word(i, readIdent(css, i + 1).end);
    } else if (startsIdent(css, i)) {
      const ident = readIdent(css, i);
      if (
        ident.value.toLowerCase() === 'url' &&
        css[ident.end] === '(' &&
        unquotedUrl(css, ident.end + 1)
      ) {
        // The url runs to the first `)` not escaped, however malformed.
        let j = ident.end + 1;
        while (j < css.length && css[j] !== ')') j += css[j] === '\\' ? 2 : 1;
        i = literal(i, j + 1);
      } else {
        i = word(i, ident.end);
      }
    } else {
      text += c;
      mask += c;
      i++;
    }
  }
  return { text, mask };
}

/** Whether a `url(` whose argument starts at `i` takes it unquoted, as a url token. */
function unquotedUrl(css: string, i: number): boolean {
  let j = i;
  while (j < css.length && WHITESPACE_RE.test(css[j])) j++;
  return css[j] !== '"' && css[j] !== "'";
}

/**
 * Where the at-rule starting at `from` ends, read in the mask as the browser
 * reads it, and what it needs to be whole on its own. It ends at a `;` before
 * any block, or just past the `}` closing its block. A `}` before either is
 * one the rule cannot own: it ends the rule there, closed with a `;`. An
 * unclosed block gets its closing braces, so the rule never swallows what
 * follows it.
 */
function atRuleEnd(mask: string, from: number): { end: number; close: string } {
  let depth = 0;
  for (let i = from; i < mask.length; i++) {
    const c = mask[i];
    if (depth === 0 && c === ';') return { end: i + 1, close: '' };
    if (depth === 0 && c === '}') return { end: i, close: ';' };
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { end: i + 1, close: '' };
  }
  return { end: mask.length, close: depth > 0 ? '}'.repeat(depth) : ';' };
}

/**
 * Lifts the at-rules that cannot sit inside `@scope` out of the sheet, and
 * balances what is left. Balancing is the point: a page's `}` with nothing
 * open would close the `@scope` wrapper this is about to go inside, and every
 * rule after it would apply to the whole app. Unmatched closers are dropped
 * and unclosed blocks are closed here instead.
 */
function splitGlobalAtRules(sheet: string): { hoisted: string; rest: string } {
  const { text: css, mask } = maskCssLiterals(sheet);
  const hoisted: string[] = [];
  const kept: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < css.length; ) {
    const rule =
      depth === 0
        ? GLOBAL_AT_RULES.find(
            (r) =>
              mask.slice(i, i + r.length).toLowerCase() === r && !isNameChar(mask[i + r.length]),
          )
        : undefined;
    if (rule) {
      const { end, close } = atRuleEnd(mask, i);
      kept.push(css.slice(from, i));
      hoisted.push(css.slice(i, end) + close);
      i = end;
      from = end;
      continue;
    }
    if (mask[i] === '{') depth++;
    else if (mask[i] === '}') {
      if (depth === 0) {
        kept.push(css.slice(from, i));
        from = i + 1;
      } else depth--;
    }
    i++;
  }
  kept.push(css.slice(from));
  return { hoisted: hoisted.join('\n'), rest: kept.join('') + '}'.repeat(depth) };
}

/**
 * The app's own elements inside a page (markers, bubbles, § buttons, the block
 * toolbar) stay out of its CSS.
 */
export const PAGE_SCOPE_LIMIT = '.docws-marker-anchor, .docws-block-actions';
/**
 * The app resets every element's margin, padding, box model and scrollbars; a
 * page starts from the browser's defaults instead. The scope root stands in
 * for the page's <body>, so it is reverted with the rest. Zero specificity
 * keeps this below any rule the page has, and it comes first so even the
 * page's own `*` rules win. The scrollbars take `initial` rather than
 * `revert`: their colour is inherited, so reverting it would only pick the
 * app's own up again from the ancestor.
 */
const BROWSER_DEFAULTS =
  ':where(:scope, :scope *) { margin: revert; padding: revert; box-sizing: revert; scrollbar-width: initial; scrollbar-color: initial; }';

/** A selector that is nothing but `*`, optionally with pseudos: `*`, `*::before`, `*:not(pre)`. */
const UNIVERSAL_SELECTOR_RE = /^\s*\*(?:::?[\w-]+(?:\([^()]*\))?)*\s*$/;
/** A rule's selector list: what stands between the end of the last block and its `{`. */
const SELECTOR_LIST_RE = /(^|[{};])([^{};@]*)(?=\{)/g;

/**
 * `*` matches everything in the scope but never the scope root itself, so a
 * page's own reset (`* { margin: 0 }`) would skip the element standing in for
 * its <body> and leave the browser's body margin on it. Every universal
 * selector gets a `:scope` twin, which does match the root.
 */
function widenUniversalSelectors(css: string): string {
  return css.replace(SELECTOR_LIST_RE, (match, lead: string, selectors: string) => {
    const twins = selectors
      .split(',')
      .filter((s) => UNIVERSAL_SELECTOR_RE.test(s))
      .map((s) => s.trim().replace('*', ':scope'));
    return twins.length > 0 ? `${lead}${selectors.trimEnd()}, ${twins.join(', ')} ` : match;
  });
}

/** The root font size every `rem` in the sheet is measured against. */
const DEFAULT_ROOT_PX = 16;
/** A root rule's declarations: only `html`/`:root` move what `rem` means. */
const ROOT_RULE_RE = /(?:^|[};])\s*(?::root|html)\s*\{([^{}]*)\}/g;
const ROOT_FONT_SIZE_RE = /(?:^|;)\s*font-size\s*:\s*(\d*\.?\d+)(px|%)/gi;
const REM_LENGTH_RE = /(-?\d*\.?\d+)rem\b/g;

/** The page's root font size in px, from its last `html`/`:root` declaration. */
function rootFontSizePx(css: string): number {
  let px = DEFAULT_ROOT_PX;
  for (const [, declarations] of css.matchAll(ROOT_RULE_RE))
    for (const [, size, unit] of declarations.matchAll(ROOT_FONT_SIZE_RE))
      px = unit === '%' ? (Number(size) / 100) * DEFAULT_ROOT_PX : Number(size);
  return px;
}

/**
 * A page's `rem` is measured against the app's root element, not the page's,
 * so a page that moves its root size (`:root { font-size: 62.5% }`, to make
 * `1.6rem` mean 16px) renders every rem-sized thing at the app's scale
 * instead. Those lengths are resolved here, against the size the page set.
 *
 * shortcut: pages that leave the root size alone are untouched, since the
 * app's root is the browser default the page would have had. Root sizes in
 * `em` are left alone too, rather than resolved by hand.
 */
function resolveRemLengths(css: string): string {
  const rootPx = rootFontSizePx(css);
  if (rootPx === DEFAULT_ROOT_PX) return css;
  return css.replace(REM_LENGTH_RE, (_m, length: string) => `${Number(length) * rootPx}px`);
}

/**
 * Confines a page's stylesheet to one viewer. `@scope` keeps every selector
 * inside the scope root and out of the app's elements placed within it;
 * `html`, `:root` and `body` rules are pointed at the root so page-level
 * fonts, colours, custom properties and widths still apply. `@import` is
 * dropped so a document cannot pull a whole sheet in; a hoisted `@font-face`
 * can still fetch its `src`, which wants a Content-Security-Policy rather
 * than more parsing here.
 *
 * shortcut: the rewrites are regexes, not a CSS parser, so the words inside
 * strings or attribute values would be rewritten too.
 */
export function scopePageCss(css: string, scope: string): string {
  const cleaned = maskCssLiterals(css).text.replace(/@import\b[^;]*;/g, '');
  const split = splitGlobalAtRules(resolveRemLengths(cleaned));
  const rewritten = widenUniversalSelectors(split.rest).replace(ROOT_SELECTOR_RE, '$1:scope');
  // The rewrites read raw text, so a selector they copy can carry a quote or
  // bracket that moves where a string ends: balance again what they produced,
  // since that is the text the browser reads.
  const balanced = splitGlobalAtRules(rewritten);
  const hoisted = [split.hoisted, balanced.hoisted].filter(Boolean).join('\n');
  return `${hoisted}\n@scope (${scope}) to (${PAGE_SCOPE_LIMIT}) {\n${BROWSER_DEFAULTS}\n${balanced.rest}\n}`;
}
