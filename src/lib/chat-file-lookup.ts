import { untrack } from 'solid-js';
import { createStore } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { findBareFile } from './find-bare-file';
import { invoke } from './ipc';
import { errMessage, warn as logWarn } from './log';

// An agent often names a file before it writes it, so a miss is tried again later.
const MISS_RETRY_MS = 5_000;

/** Finds the files a chat names relative to its worktree, such as `random.html`. */
export interface ChatFiles {
  /**
   * The path a relative name opens, once a lookup has found the file; undefined
   * until then, or when there is none. Starts the lookup, and reading it inside a
   * reactive scope re-runs that scope once the file turns up.
   */
  find(name: string): string | undefined;
}

interface LookupTask {
  worktreePath: string;
  baseBranch?: string;
}

/** The worktree path `name` means, or undefined when there is no such file. */
async function lookUp(name: string, task: LookupTask): Promise<string | undefined> {
  const root = task.worktreePath;
  if (!name.includes('/')) {
    // A bare name may also mean the task's only changed file of that name, as in the terminal.
    const file = await findBareFile(name, task);
    return file?.slice(root.length + 1);
  }
  try {
    return (await invoke<boolean>(IPC.CheckPathExists, { path: `${root}/${name}` }))
      ? name
      : undefined;
  } catch (error) {
    logWarn('chat.links', `Could not look up ${name}`, { error: errMessage(error) });
    return undefined;
  }
}

/**
 * Finds the files a chat names relative to its worktree, as the terminal does:
 * a name links only to a file that is there, never to a guess.
 */
export function createChatFileLookup(task: () => LookupTask): ChatFiles {
  // A store tracks each name on its own, so a found file re-renders only the
  // messages that name it.
  const [found, setFound] = createStore<Record<string, string>>({});
  const lookedUpAt = new Map<string, number>();
  return {
    find(name) {
      // Keyed by worktree too, so a found file never links into another task's worktree.
      const current = untrack(task);
      const key = `${current.worktreePath}\n${name}`;
      const file = found[key];
      if (file !== undefined) return file;
      const at = lookedUpAt.get(key);
      if (at === undefined || Date.now() - at >= MISS_RETRY_MS) {
        lookedUpAt.set(key, Date.now());
        void lookUp(name, current).then((path) => path && setFound(key, path));
      }
      return undefined;
    },
  };
}
