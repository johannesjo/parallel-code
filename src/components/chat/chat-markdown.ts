import {
  Marked,
  type MarkedExtension,
  type RendererObject,
  type Token,
  type TokenizerExtension,
  type Tokens,
} from 'marked';
import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  untrack,
  useContext,
} from 'solid-js';
import { isImagePath } from '../../../electron/shared/image-file';
import { renderMarkdownWithHighlighting } from '../../lib/marked-shiki';
import { tableScrollRenderer } from '../../lib/marked-table';
import { sanitizeUntrustedMarkdown } from '../../lib/sanitize';
import { warn, errMessage } from '../../lib/log';
import type { ChatFiles } from '../../lib/chat-file-lookup';

/** The chat's file lookup; absent where relative names cannot open, as on the phone. */
export const ChatFilesContext = createContext<ChatFiles>();

/** Where a link to a worktree file points; the chat view routes these to the editor. */
export const FILE_LINK_PREFIX = '#parallel-code-file=';

/** The file an agent-written link names, or undefined for web and in-page links,
 *  which keep their default behaviour. */
export function linkedFile(href: string): string | undefined {
  const fileLink = href.startsWith(FILE_LINK_PREFIX);
  if (
    !fileLink &&
    (href.startsWith('#') || href.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(href))
  )
    return undefined;
  const target = fileLink ? decodeURIComponent(href.slice(FILE_LINK_PREFIX.length)) : href;
  const [path, fragment] = target.split('#');
  const line = fragment && /^L(\d+)(?:-L\d+)?$/.exec(fragment)?.[1];
  return decodeURIComponent(path) + (line ? `:${line}` : '');
}

/** A path the agent cited, not a web address. `README.md:12` looks like a URL
 *  scheme, so a bare file-and-location is accepted before the scheme test. */
function isLocalPath(url: string): boolean {
  return (
    !!url &&
    !url.startsWith('#') &&
    !url.startsWith('//') &&
    (/^[a-z]:[\\/](?![\\/])/i.test(url) ||
      !/^[a-z][a-z0-9+.-]*:/i.test(url) ||
      /^[^/:]+\.[^/:]+:\d+(?::\d+)?$/.test(url))
  );
}

const SAFE_LINK = /^(?:https?:|mailto:|#)/i;

function fileLinkHtml(path: string, label: string): string {
  const href = `${FILE_LINK_PREFIX}${encodeURIComponent(path)}`;
  return `<a href="${escapeAttr(href)}" title="${escapeAttr(path)}">${label}</a>`;
}

// An absolute or home path an agent printed, as the terminal links one. `//`
// stays text: Windows reads it as a network path and would send credentials there.
const PATH = String.raw`~?\/(?![\/\s])[\w@.+-]+(?:\/[\w@.+-]*)*(?::\d+(?::\d+)?)?`;
// A local `file://` address, as agents print for files to open in a browser. Only
// an empty or `localhost` host: another host is a network share.
const FILE_URL = String.raw`file:\/\/(?:localhost)?\/(?:[a-z]:\/)?(?![\/\s])[\w@.+%-]+(?:\/[\w@.+%-]*)*`;
// A prose path ends at a space, a tag or the end, after any closing punctuation: one
// that runs into other characters (`/home/josé`, `file(1).txt`) is left as text
// rather than linking the shorter path in front of them.
const PROSE_PATH = new RegExp(`^(?:${FILE_URL}|${PATH})(?=[.,;:!?)\\]"'*~\`>]*(?:\\s|$|<))`, 'i');
const CODE_PATH = new RegExp(`^\`(${FILE_URL}|${PATH})\`(?!\`)`, 'i');
// A name relative to the worktree, such as `random.html`, `src/app.ts:12` or `.env`.
// It links only once a lookup finds the file: `Node.js` and `props.task` read the
// same way. A name needs an extension or a leading dot, else every word is a lookup.
// A `../` path stays text; it would lead out of the worktree. Folders are capped,
// as a long run of `a/` that fails at its end retried from every folder.
const RELATIVE = String.raw`(?:\.\/)?(?:\.?[\w@+-][\w@.+-]*\/){0,30}(?:\.[\w@+-][\w@.+-]*|[\w@+-][\w@.+-]*\.[a-z][\w-]*)(?::\d+(?::\d+)?)?`;
const PROSE_RELATIVE = new RegExp(`^${RELATIVE}(?=[.,;:!?)\\]"'*~\`>]*(?:\\s|$|<))`, 'i');
const CODE_RELATIVE = new RegExp(`^\`(${RELATIVE})\`(?!\`)`, 'i');
/** Where a prose path may begin: not inside a word, a URL or another path. */
const PATH_BOUNDARY = /[\p{L}\p{N}_@.:/~\\-]/u;
const PATH_START = new RegExp(`(?<!${PATH_BOUNDARY.source})(?:${FILE_URL}|${PATH})|\``, 'iu');
const PATH_OR_NAME_START = new RegExp(
  `(?<!${PATH_BOUNDARY.source})(?:${FILE_URL}|${PATH}|${RELATIVE})|\``,
  'iu',
);

/** The local path a `file://` address names, still percent-encoded because
 *  `linkedFile` decodes it on click; undefined for any other text, a remote host,
 *  a network path or a malformed escape. A query is not part of the file. */
function fileUrlPath(url: string): string | undefined {
  const match = /^file:\/\/(?:localhost)?(\/[^?]*)/i.exec(url);
  if (!match) return undefined;
  // `file:///C:/x` names `C:/x` on Windows.
  const path = /^\/[a-z]:\//i.test(match[1]) ? match[1].slice(1) : match[1];
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
  // `//host` is a network path, which Windows would send credentials to.
  return /^[\\/]{2}/.test(decoded) || decoded.includes('\0') ? undefined : path;
}

/** The file a printed path or `file://` address opens, or undefined to leave it as text. */
function printedPathTarget(text: string): string | undefined {
  if (/^file:/i.test(text)) return fileUrlPath(text);
  return isLinkablePath(text) ? text : undefined;
}

/** A lone root such as `/usr`, `/usr/` or `/s` is prose more often than a file. */
function isLinkablePath(path: string): boolean {
  const file = path.replace(/:\d+(?::\d+)?$/, '').replace(/\/$/, '');
  return file.startsWith('~/') || file.indexOf('/', 1) > 0 || file.includes('.');
}

/** The file a relative name opens, keeping its `:line`, once `files` has found it. */
function foundFile(text: string, files: ChatFiles): string | undefined {
  const [, name, line = ''] = /^(.*?)((?::\d+){1,2})?$/.exec(text) ?? [];
  const file = name && files.find(name.replace(/^\.\//, ''));
  return file ? file + line : undefined;
}

type PathExtension = TokenizerExtension & { renderer: (token: Tokens.Generic) => string };

/** Bare paths in text and inline code open like a cited file, outside link labels;
 *  so do names relative to the worktree, once `files` has found them. */
function barePaths(files?: ChatFiles): PathExtension {
  return {
    name: 'barePath',
    level: 'inline',
    start: (src) => src.match(files ? PATH_OR_NAME_START : PATH_START)?.index,
    tokenizer(src, tokens) {
      if (this.lexer.state.inLink) return undefined;
      const printedCode = CODE_PATH.exec(src);
      const code = printedCode ?? (files && CODE_RELATIVE.exec(src));
      if (code) {
        const path = printedCode ? printedPathTarget(code[1]) : files && foundFile(code[1], files);
        return path
          ? { type: 'barePath', raw: code[0], text: code[1], path, code: true }
          : undefined;
      }
      if (PATH_BOUNDARY.test(tokens.at(-1)?.raw.slice(-1) ?? '')) return undefined;
      const printed = PROSE_PATH.exec(src);
      const match = printed ?? (files && PROSE_RELATIVE.exec(src));
      // Trailing punctuation ends the sentence, not the path.
      const text = match?.[0].replace(/[.,;:!?]+$/, '');
      if (!text) return undefined;
      const path = printed ? printedPathTarget(text) : files && foundFile(text, files);
      return path ? { type: 'barePath', raw: text, text, path } : undefined;
    },
    renderer(token) {
      const label = escapeHtml(String(token.text));
      return fileLinkHtml(String(token.path), token.code ? `<code>${label}</code>` : label);
    },
  };
}

/** Images inside a link's label. A link cannot hold another, so these show as text. */
const labelImages = new WeakSet<Token>();

// Marked at render time: the highlighting renderer skips marked's `walkTokens` hook.
function markLabelImages(tokens: Token[]): void {
  for (const token of tokens) {
    if (token.type === 'image') labelImages.add(token);
    else if ('tokens' in token && token.tokens) markLabelImages(token.tokens);
  }
}

const BREAK = /^<br\s*\/?>$/i;

const chatRenderer: RendererObject = {
  // Agent text is untrusted: even sanitized, its markup could pass for the app's
  // own text or controls. Raw HTML shows as the text it is; only a line break,
  // common in tables, still breaks the line.
  html(token: Tokens.HTML | Tokens.Tag) {
    const text = token.text.trim();
    if (BREAK.test(text)) return '<br>';
    return 'block' in token && token.block
      ? `<p>${escapeHtml(text)}</p>\n`
      : escapeHtml(token.text);
  },
  link(token: Tokens.Link) {
    const filePath = fileUrlPath(token.href);
    if (filePath !== undefined || isLocalPath(token.href) || SAFE_LINK.test(token.href))
      markLabelImages(token.tokens);
    if (filePath !== undefined)
      return fileLinkHtml(filePath, this.parser.parseInline(token.tokens));
    // Web, mail and in-page links keep marked's own rendering. Any other scheme
    // is shown as its text: no link beats trusting the sanitizer with `javascript:`.
    if (!isLocalPath(token.href))
      return SAFE_LINK.test(token.href) ? false : this.parser.parseInline(token.tokens);
    const title = escapeAttr(token.title || token.href);
    const href = `${FILE_LINK_PREFIX}${encodeURIComponent(token.href)}`;
    return `<a href="${escapeAttr(href)}" title="${title}">${this.parser.parseInline(token.tokens)}</a>`;
  },
  image(token: Tokens.Image) {
    // An image loads as soon as it renders, so a remote one would send whatever its
    // URL carries without a click. A web or local image shows as a link to it instead,
    // any other scheme as its alt text; only inline data, which fetches nothing, stays.
    if (/^data:/i.test(token.href)) return false;
    const alt = this.parser.parseInline(token.tokens, this.parser.textRenderer);
    // Marked escapes markup while preserving entities already present in the alt text.
    const label = this.text({ type: 'text', raw: alt, text: alt });
    if (labelImages.has(token)) return label || escapeHtml(token.href);
    const file = fileUrlPath(token.href) ?? (isLocalPath(token.href) ? token.href : undefined);
    if (file !== undefined && isImagePath(file))
      return fileLinkHtml(file, label || escapeHtml(file));
    const href = /^https?:/i.test(token.href) ? webHref(token.href) : null;
    if (href === null) return label;
    const title = token.title ? ` title="${escapeAttr(token.title)}"` : '';
    return `<a href="${escapeAttr(href)}"${title}>${label || escapeHtml(token.href)}</a>`;
  },
};

/** The href marked itself writes for a link, or null where marked writes no link. */
function webHref(href: string): string | null {
  try {
    return encodeURI(href).replace(/%25/g, '%');
  } catch (error) {
    // A lone surrogate cannot be encoded; marked shows such a link as its text.
    if (error instanceof URIError) return null;
    throw error;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

const CODE_FENCE = /^ {0,3}(```|~~~)/m;

function chatMarkdown(files?: ChatFiles): MarkedExtension {
  return { renderer: chatRenderer, extensions: [barePaths(files)] };
}

const plain = new Marked(chatMarkdown(), { renderer: tableScrollRenderer });
// One parser per lookup (each message wraps the chat's), rather than one per streamed frame.
const withFiles = new WeakMap<ChatFiles, Marked>();

function plainFor(files: ChatFiles | undefined): Marked {
  if (!files) return plain;
  let marked = withFiles.get(files);
  if (!marked) {
    marked = new Marked(chatMarkdown(files), { renderer: tableScrollRenderer });
    withFiles.set(files, marked);
  }
  return marked;
}

/** Synchronous and unhighlighted: cheap enough to run on every streamed frame.
 *  With `files`, names relative to the worktree link once a lookup finds them. */
export function renderChatMarkdown(markdown: string, files?: ChatFiles): string {
  return sanitizeUntrustedMarkdown(plainFor(files).parse(markdown, { async: false }));
}

/** Streamed text changes every animation frame; re-parsing a long message that
 *  often costs more than the reader can see, so streaming renders are spaced out. */
const STREAM_RENDER_MS = 60;

/**
 * Chat message HTML. While the text streams it is re-parsed plainly, at most every
 * STREAM_RENDER_MS; once it settles, Shiki highlights its code blocks. The plain
 * result stays on screen until the highlighted one is ready, so nothing flashes.
 * A relative file name links once the chat's lookup finds it; see ChatFiles.
 */
export function createChatMarkdown(
  text: () => string,
  streaming: () => boolean,
  files: ChatFiles | undefined = useContext(ChatFilesContext),
): () => string {
  // The names the last plain render asked about, so a found file re-renders the text.
  let asked: string[] = [];
  const recording: ChatFiles | undefined = files && {
    find(name) {
      asked.push(name);
      return files.find(name);
    },
  };
  const links = () => asked.map((name) => files?.find(name) ?? '').join('\n');
  const parse = (source: string) => {
    asked = [];
    return renderChatMarkdown(source, recording);
  };
  const [html, setHtml] = createSignal(untrack(() => parse(text())));
  let rendered = untrack(text);
  let renderedLinks = untrack(links);
  let renderedAt = -Infinity;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const renderPlain = (source: string) => {
    rendered = source;
    renderedAt = performance.now();
    setHtml(parse(source));
    renderedLinks = untrack(links);
  };
  const [timedRender, setTimedRender] = createSignal(0);
  createEffect(() => {
    timedRender();
    const source = text();
    const found = links();
    const thisGeneration = ++generation;
    clearTimeout(timer);
    // Replacing the HTML drops the reader's selection, so only do it for new text,
    // a newly found file or colour.
    const fresh = source !== rendered;
    const relinked = found !== renderedLinks;
    if (streaming()) {
      const wait = STREAM_RENDER_MS - (performance.now() - renderedAt);
      if ((fresh || relinked) && wait <= 0) renderPlain(source);
      else if (fresh || relinked)
        timer = setTimeout(() => {
          renderPlain(source);
          // Outside the effect, this render's names went untracked; re-reading them subscribes.
          setTimedRender((count) => count + 1);
        }, wait);
      return;
    }
    const highlighted = CODE_FENCE.test(source);
    // Highlighted text gains its links with its colours; a plain pass would drop them.
    if (fresh || (relinked && !highlighted)) renderPlain(source);
    else renderedLinks = found;
    if (!highlighted) return;
    renderMarkdownWithHighlighting(source, chatMarkdown(files))
      .then((result) => {
        if (thisGeneration === generation) setHtml(result);
      })
      .catch((error: unknown) => {
        // The plain rendering is already showing; only the colours are missing.
        warn('chat', 'Code highlighting failed', { error: errMessage(error) });
      });
  });
  return html;
}
