import { createEffect, createSignal, onCleanup } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { errMessage, warn } from '../../lib/log';
import type { Project } from '../../store/types';

/**
 * Where the code a document describes can be read, for a tour that checks the
 * document against it: null where there is none or it cannot be found out,
 * undefined until that is known. The backend is asked, because a quick edit's project folder is a
 * private copy holding the document alone, and its code lies with the original.
 */
export function createCodeFolder(
  project: () => Pick<Project, 'path' | 'quickEditSource'>,
): () => string | null | undefined {
  const [folder, setFolder] = createSignal<string | null>();
  createEffect(() => {
    const { path, quickEditSource } = project();
    let wanted = true;
    onCleanup(() => (wanted = false));
    setFolder(undefined);
    invoke<string | null>(IPC.DocumentCodeFolder, { projectRoot: path, quickEditSource })
      .then((found) => wanted && setFolder(found))
      .catch((cause: unknown) => {
        warn('doc-tour', `Could not find the document's code: ${errMessage(cause)}`);
        // Counts as none: the check stays off, and saved notes that cite code are left as they are.
        if (wanted) setFolder(null);
      });
  });
  return folder;
}
