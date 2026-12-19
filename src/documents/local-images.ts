import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { resolveDocumentLink } from './links';
import type { Project } from '../store/types';

/**
 * Absolute path of the project file an image `src` names, or null for web,
 * data and other-scheme sources and for paths that climb out of the project.
 * Resolved like a link: against the document's folder, `/` from the project root.
 */
export function localImagePath(
  src: string,
  documentPath: string,
  projectRoot: string,
): string | null {
  const link = resolveDocumentLink(src, documentPath);
  return link?.kind === 'file' ? `${projectRoot}/${link.path}` : null;
}

/**
 * The folder a document's images are resolved from. A quick edit's project is
 * a private copy holding the document alone, so its images lie beside the original.
 *
 * shortcut: rooted at the original's folder, so `../` and `/` sources there
 * stay unresolved — root at its repository instead if documents need them.
 */
export function imageRoot(project: Pick<Project, 'path' | 'quickEditSource'>): string {
  const source = project.quickEditSource;
  return source ? source.replace(/[\\/][^\\/]*$/, '') : project.path;
}

/** Reads an image file of the project as a data URL. */
export const readImageFile = (filePath: string): Promise<string> =>
  invoke<string>(IPC.ReadImageFile, { filePath });

/**
 * The reader behind the live editor's images: the data URL of the project file
 * a document's image `src` names, or null for a source that is not one.
 */
export function createLocalImageReader(options: {
  projectRoot: string;
  documentPath: string;
}): (src: string) => Promise<string> | null {
  return (src) => {
    const path = localImagePath(src, options.documentPath, options.projectRoot);
    return path ? readImageFile(path) : null;
  };
}

interface LocalImageOptions {
  projectRoot: string;
  documentPath: string;
  /** Reads an image file as a data URL. */
  read: (path: string) => Promise<string>;
}

/**
 * Shows a document's own images. Rendered markup sits in the app's page, so a
 * relative `src` would resolve against the app instead of the document's
 * folder and never load. Each such image, including those of later re-renders,
 * is read from the project and its `src` replaced with the contents.
 * Returns the function that stops watching.
 *
 * shortcut: only `<img src>`; `srcset`, `<picture>` sources and CSS
 * `url()` backgrounds still resolve against the app — handle them here too if
 * documents need them.
 */
export function watchLocalImages(container: HTMLElement, options: LocalImageOptions): () => void {
  // A file that cannot be read is tried once per element, not on every mutation.
  const seen = new WeakSet<HTMLImageElement>();
  // Every save re-renders the markup. Showing the last contents at once, before
  // paint, keeps images from blinking; the read after it catches a changed file.
  const loaded = new Map<string, string>();
  const load = (img: HTMLImageElement) => {
    if (seen.has(img)) return;
    seen.add(img);
    const src = img.getAttribute('src') ?? '';
    const path = localImagePath(src, options.documentPath, options.projectRoot);
    if (!path) return;
    const shown = loaded.get(path);
    if (shown) img.setAttribute('src', shown);
    const current = shown ?? src;
    options.read(path).then(
      (dataUrl) => {
        loaded.set(path, dataUrl);
        // A newer render may have replaced the source meanwhile.
        if (img.getAttribute('src') === current && dataUrl !== current)
          img.setAttribute('src', dataUrl);
      },
      (error: unknown) => {
        // The document names a file that is not there: the image stays broken, as in a browser.
        warn('documents', `Could not load image ${path}: ${errMessage(error)}`);
      },
    );
  };
  const scan = () => container.querySelectorAll('img').forEach(load);
  const observer = new MutationObserver(scan);
  observer.observe(container, { childList: true, subtree: true });
  scan();
  return () => observer.disconnect();
}
