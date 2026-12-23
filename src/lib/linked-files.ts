/**
 * Files and web links an agent mentioned in a reply, for the Links card: the
 * same targets the terminal makes clickable, minus bare file names, which need
 * a lookup to resolve.
 */

import { isImagePath } from '../../electron/shared/image-file';
import { SLOT_LIMITS, type CardItem } from './card-slots';
import { fileLinkKind } from './file-kind';
import { matchLinkTargets, terminalLinkFilePath } from './terminalLinks';

/**
 * A network path (`//host/share`, `\\host\share`, or any mix such as
 * `/\host\share`, since Windows takes either slash): reading one, as a preview
 * does unasked, makes Windows connect to that host and send the user's credentials.
 */
const NETWORK_PATH = /^[\\/]{2}/;
/** A file name ends in a letter-led extension; `Next.js/React` or `5.00/month` is prose. */
const FILE_NAME = /\.[A-Za-z][\w-]*$/;

/** A path that starts at a root, the home folder or a drive; anything else is the worktree's. */
const ROOTED = /^(\/|~\/|[A-Za-z]:[\\/])/;

/** Plain text and data an agent writes as output, not code: a report, a table, a log. */
const OUTPUT_FILE = /\.(txt|csv|tsv|log)$/i;

/**
 * Code in the project is left out: the changes list already shows what was
 * edited, and source links would crowd out the screenshots and docs.
 */
function isProjectCode(shown: string): boolean {
  const kind = fileLinkKind(shown);
  const code = kind === 'executable' || (kind === 'text' && !OUTPUT_FILE.test(shown));
  return code && !ROOTED.test(shown) && !shown.startsWith('../');
}

/** `./a/b` and `a/b` name the same file. */
function normalize(path: string): string {
  return path.replace(/^(\.\/)+/, '');
}

/** A file as the card lists it: relative to the worktree when inside it, without `:line`. */
function shownPath(text: string, root: string | undefined): string {
  const path = terminalLinkFilePath(text);
  if (root && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  return normalize(path);
}

/**
 * The links in `reply` as card items, each once in order of first mention.
 * A file carries its path as `file`, which is what shows an image's preview.
 */
export function linkItems(reply: string, root: string | undefined): CardItem[] {
  const seen = new Set<string>();
  const items: CardItem[] = [];
  for (const line of reply.split('\n')) {
    for (const { text, kind, index } of matchLinkTargets(line)) {
      // A hook-reported reply is clipped with "…" (or " … " where its middle was); a link cut there points nowhere.
      if (/^ ?…/.test(line.slice(index + text.length))) continue;
      // A folder ends in a slash; the card lists files.
      if (kind === 'path' && text.endsWith('/')) continue;
      const target = kind === 'url' ? text : shownPath(text, root);
      if (kind === 'path' && (NETWORK_PATH.test(target) || !FILE_NAME.test(target))) continue;
      if (kind === 'path' && isProjectCode(target)) continue;
      // shortcut: an over-long link is skipped, not clipped — a clipped one would point nowhere
      if (seen.has(target) || target.length > SLOT_LIMITS.itemText) continue;
      seen.add(target);
      items.push({
        text: target,
        severity: 'info',
        ...(kind === 'path' && { file: target }),
      });
      if (items.length === SLOT_LIMITS.addUpItems) return items;
    }
  }
  return items;
}

/**
 * The path to read a listed file from; undefined for a network path, or a
 * relative one without a worktree. Card items can come from an agent, so this
 * is checked again here rather than trusted from `linkItems`.
 */
export function resolveLinkedFile(path: string, root: string | undefined): string | undefined {
  const file = terminalLinkFilePath(path);
  if (NETWORK_PATH.test(file)) return undefined;
  if (ROOTED.test(file)) return file;
  return root ? `${root.replace(/[\\/]$/, '')}/${normalize(file)}` : undefined;
}

/** Local image links in the order they appear in a card or chat. */
export function linkedImagePaths(paths: readonly string[], root: string | undefined): string[] {
  return paths.flatMap((path) => {
    const file = resolveLinkedFile(path, root);
    return file && isImagePath(file) ? [file] : [];
  });
}

/** The part after the last `/` or `\`. */
function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/**
 * How a listed file reads in a card: its name alone, or its whole path when
 * another file in `listed` has the same name, so the two stay apart.
 */
export function fileLabel(path: string, listed: readonly string[]): string {
  const file = terminalLinkFilePath(path);
  const name = baseName(file);
  const clashes = listed.some((other) => {
    const otherFile = terminalLinkFilePath(other);
    return otherFile !== file && baseName(otherFile) === name;
  });
  // A path ending in a separator has no name to show.
  return clashes || !name ? path : baseName(path);
}

/** `example.com/a/b/c` as `example.com/…/b/c`: the host and the path's last two parts. */
function shortUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = parsed.host.replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);
  const tail = parts.slice(-2).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  if (!tail.length) return host;
  return `${host}/${parts.length > 2 ? '…/' : ''}${tail.join('/')}`;
}

/**
 * How a web link reads in a card: its host and the end of its path, without
 * the query, or the whole URL when another link in `listed` would read the same.
 */
export function urlLabel(url: string, listed: readonly string[]): string {
  const label = shortUrl(url);
  const clashes = listed.some((other) => other !== url && shortUrl(other) === label);
  return clashes ? url : label;
}
