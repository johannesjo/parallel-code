import { For, Show, createResource, createSignal, onCleanup, onMount } from 'solid-js';
import { isImagePath } from '../../../electron/shared/image-file';
import { errMessage, warn } from '../../lib/log';
import { terminalLinkFilePath } from '../../lib/terminalLinks';
import type { ChatFiles } from '../../lib/chat-file-lookup';
import { FILE_LINK_PREFIX, linkedFile, renderChatMarkdown } from './chat-markdown';

/** Reads the image files an agent links to. */
export interface LinkedImageSource {
  /** The file a path in an answer names, or undefined when it is not there. */
  locate: (link: string) => Promise<string | undefined>;
  /** A located file as a data URL. */
  read: (file: string) => Promise<string>;
}

/** Enough for a set of screenshots; further images stay links in the text. */
const MAX_SHOWN = 12;

/** How far outside the visible log an image starts to load, so it is there on arrival. */
const LOAD_MARGIN = '400px';

/** The image files the links in a rendered answer name, each once, in order. */
export function imageLinks(markdown: HTMLElement): string[] {
  const paths = Array.from(markdown.querySelectorAll('a[href]'), (link) => {
    try {
      return terminalLinkFilePath(linkedFile(link.getAttribute('href') ?? '') ?? '');
    } catch (error) {
      // A malformed escape in an agent's link; clicking the link reports it.
      warn('chat.links', 'Could not read a link target', { error: errMessage(error) });
      return '';
    }
  });
  return [...new Set(paths.filter(isImagePath))];
}

/** The same from an answer's text, for one that is not in the page; see createBuildUp. */
export function imageLinksInText(text: string, files: ChatFiles): string[] {
  // Most messages name no image, and rendering all of a long chat would hold up the click.
  if (!text.match(/\.\w+/g)?.some(isImagePath)) return [];
  const html = renderChatMarkdown(text, files);
  return imageLinks(new DOMParser().parseFromString(html, 'text/html').body);
}

/** A failed lookup or read only costs the thumbnail; the link in the text remains. */
function orLog<T>(result: Promise<T>, fallback: T): Promise<T> {
  return result.catch((error: unknown) => {
    warn('chat.images', 'No thumbnail for a linked image', { error: errMessage(error) });
    return fallback;
  });
}

function LoadedImage(props: { path: string; source: LinkedImageSource }) {
  // shortcut: reads the whole image — a thumbnail IPC if large screenshots lag
  const [src] = createResource(
    () => ({ path: props.path, source: props.source }),
    ({ path, source }) => orLog(source.read(path), ''),
  );
  // An empty or damaged file reads fine, but does not show.
  const [broken, setBroken] = createSignal(false);
  return (
    <Show when={!broken() && src()} fallback={src.state === 'ready' && 'No preview'}>
      {(url) => <img src={url()} alt="" onError={() => setBroken(true)} />}
    </Show>
  );
}

/** One image. A file link like those in the text, so the chat's click and
 *  right-click handling opens it the same way. It holds the image only while near
 *  the visible log, as a long chat's screenshots would otherwise all stay in memory. */
function LinkedImage(props: { path: string; source: LinkedImageSource }) {
  let link!: HTMLAnchorElement;
  const [near, setNear] = createSignal(false);
  onMount(() => {
    const observer = new IntersectionObserver(
      // Several can queue up; the last is the current state.
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      { root: link.closest('.chat-scroll'), rootMargin: LOAD_MARGIN },
    );
    observer.observe(link);
    onCleanup(() => observer.disconnect());
  });
  return (
    <a
      ref={link}
      class="chat-linked-image"
      // Encoded twice, as `linkedFile` decodes the link and then the path in it.
      href={FILE_LINK_PREFIX + encodeURIComponent(encodeURIComponent(props.path))}
      title={props.path}
      aria-label={`Open image ${props.path}`}
    >
      <Show when={near()}>
        <LoadedImage path={props.path} source={props.source} />
      </Show>
    </a>
  );
}

/**
 * Thumbnails of the image files an answer links to, below its text. Whether a file
 * exists is settled up front, since agents also name images they deleted or never
 * wrote; the image itself loads only once the reader scrolls near it.
 */
export function LinkedImages(props: { links: string[]; source: LinkedImageSource }) {
  const [found] = createResource(
    () => ({ links: props.links, source: props.source }),
    async ({ links, source }) => {
      const shown = links.slice(0, MAX_SHOWN);
      const files = await Promise.all(shown.map((link) => orLog(source.locate(link), undefined)));
      // Agents name one file in several ways, such as by its relative and absolute path.
      return [...new Set(files.filter((file) => file !== undefined))];
    },
  );
  return (
    <Show when={found.latest?.length}>
      <div class="chat-linked-images">
        <For each={found.latest}>{(path) => <LinkedImage path={path} source={props.source} />}</For>
      </div>
    </Show>
  );
}
