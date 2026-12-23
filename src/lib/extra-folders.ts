/** More than anyone attaches; bounds a corrupted state file. */
const MAX_EXTRA_FOLDERS = 20;

/** POSIX root, Windows drive (`C:\` or `C:/`) or UNC (`\\server`). */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * Agents whose CLI takes `--add-dir <folder>`, once per folder, and then lets
 * the agent edit there. OpenCode and Antigravity have no such flag; they ask
 * before touching files outside the task.
 */
const ADD_DIR_AGENTS = new Set(['claude', 'codex', 'copilot']);

/** Bare name only, like the launch's own agent checks, which never see `.exe`/`.cmd`. */
function commandName(command: string): string {
  return command.split(/[\\/]/).pop() ?? '';
}

/** A saved extra-folder list: absolute paths, once each; undefined when empty. */
export function sanitizeExtraFolders(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_EXTRA_FOLDERS) break;
    if (typeof item !== 'string') continue;
    const folder = item.trim();
    // Control characters never name a real folder and would garble the agent's argv;
    // the main process refuses `..` in any path it is handed (see validatePath).
    // eslint-disable-next-line no-control-regex -- matching control characters is the point.
    const hasControlChar = /[\0-\x1f]/.test(folder);
    if (!ABSOLUTE_PATH.test(folder) || hasControlChar || folder.includes('..')) continue;
    if (!out.includes(folder)) out.push(folder);
  }
  return out.length > 0 ? out : undefined;
}

/** Whether the agent's CLI can be given extra folders to edit. */
export function supportsExtraFolders(command: string): boolean {
  return ADD_DIR_AGENTS.has(commandName(command));
}

/**
 * Launch flags that let the agent edit `folders` besides its working folder.
 * Claude's `--add-dir` takes a list, so a positional argument after these flags
 * would be read as one more folder; only options may follow them.
 */
export function extraFolderArgs(command: string, folders: readonly string[] | undefined): string[] {
  if (!folders?.length || !supportsExtraFolders(command)) return [];
  return folders.flatMap((folder) => ['--add-dir', folder]);
}

/** Whether `folder` is `root` or lies below it. Compares spelling, not the disk. */
export function isSameOrInsideFolder(folder: string, root: string): boolean {
  const trim = (path: string) => path.replace(/[\\/]+$/, '');
  const f = trim(folder);
  const r = trim(root);
  return f === r || f.startsWith(`${r}/`) || f.startsWith(`${r}\\`);
}

/** The folder's own name, as shown in the UI. */
export function extraFolderName(folder: string): string {
  return (
    folder
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || folder
  );
}
