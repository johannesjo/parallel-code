import fs from 'fs';
import path from 'path';
import type { Notify } from './notify.js';
import { IPC } from './channels.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { exec } from './git-exec.js';

const PLANS_DIRECTORY = './.claude/plans';
/** What `ensurePlansDirectory` leaves in a settings.local.json that held nothing else. */
export const PLANS_ONLY_SETTINGS = `${JSON.stringify({ plansDirectory: PLANS_DIRECTORY }, null, 2)}\n`;

interface PlanWatcher {
  fsWatchers: fs.FSWatcher[];
  timeout: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  worktreePath: string;
  plansDirs: string[];
  watchedDirs: Set<string>;
}

const watchers = new Map<string, PlanWatcher>();

/** Plan directories to watch, relative to worktree root. */
const PLAN_DIRS = ['.claude/plans', 'docs/plans', '.'];

/** How often to check for newly created plan directories (ms). */
const DIR_POLL_INTERVAL = 3_000;

/**
 * Reads and merges `.claude/settings.local.json` in the worktree to set
 * `plansDirectory: "./.claude/plans"`. Creates the plans dir if needed.
 * No-op if already set.
 *
 * Note: Claude may also write plans to `docs/plans/` independently;
 * `startPlanWatcher` monitors both locations.
 */
export function ensurePlansDirectory(worktreePath: string): void {
  const claudeDir = path.join(worktreePath, '.claude');
  const settingsPath = path.join(claudeDir, 'settings.local.json');
  const plansDir = path.join(claudeDir, 'plans');

  // A repository, or an agent in a Docker sandbox, decides what these paths are.
  // Writing through a link would overwrite whatever file it points at on the host.
  if (isSymbolicLink(claudeDir) || isSymbolicLink(settingsPath)) {
    console.warn('[plans] .claude/settings.local.json is behind a symbolic link; leaving it alone');
    return;
  }

  let settings: Record<string, unknown> = {};
  let raw: string | undefined;
  try {
    raw = fs.readFileSync(settingsPath, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[plans] Could not read settings.local.json; leaving it alone:', e);
      return;
    }
  }
  if (raw !== undefined) {
    const parsed = parseSettings(raw);
    // Replacing a file being edited, or one that is merely malformed, would drop the
    // user's permissions and hooks; Claude then keeps its default plans directory.
    if (!parsed) {
      console.warn('[plans] settings.local.json is not a JSON object; leaving it alone');
      return;
    }
    settings = parsed;
  }

  if (settings.plansDirectory === PLANS_DIRECTORY) {
    fs.mkdirSync(plansDir, { recursive: true });
    return;
  }

  settings.plansDirectory = PLANS_DIRECTORY;
  fs.mkdirSync(claudeDir, { recursive: true });
  atomicWriteFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  fs.mkdirSync(plansDir, { recursive: true });
}

function parseSettings(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Whether `after` is the settings `before` with nothing but the app's plans folder set. */
export function onlyPlansDirectorySet(before: string, after: string): boolean {
  const [old, current] = [parseSettings(before), parseSettings(after)];
  if (!old || current?.plansDirectory !== PLANS_DIRECTORY) return false;
  delete old.plansDirectory;
  delete current.plansDirectory;
  return JSON.stringify(old) === JSON.stringify(current);
}

function isSymbolicLink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/** A plan file: its text, its name, and where it sits under the worktree. */
export interface PlanFile {
  content: string;
  fileName: string;
  /** Worktree-relative, with forward slashes; what the canvas opens. */
  relativePath: string;
}

function relativePlanPath(worktreePath: string, filePath: string): string {
  return path.relative(worktreePath, filePath).split(path.sep).join('/');
}

/** Dedicated plan directories accept every Markdown file. At the root, require
 * a plan/plans word in the filename so README.md and AGENTS.md stay out. */
function isPlanFile(worktreePath: string, plansDir: string, fileName: string): boolean {
  return (
    /\.md$/i.test(fileName) &&
    (path.relative(worktreePath, plansDir) !== '' ||
      /(?:^|[-_. ])plans?(?:$|[-_. ])/i.test(fileName.slice(0, -3)))
  );
}

function planFileNames(worktreePath: string, plansDir: string): string[] {
  try {
    return fs
      .readdirSync(plansDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isPlanFile(worktreePath, plansDir, entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Reads the newest plan file by mtime from a single directory. */
function readNewestPlan(
  worktreePath: string,
  plansDir: string,
  eligiblePaths?: ReadonlySet<string>,
): { content: string; fileName: string; filePath: string; mtime: number } | null {
  let newest: { name: string; mtime: number } | null = null;
  for (const fileName of planFileNames(worktreePath, plansDir)) {
    try {
      const filePath = path.join(plansDir, fileName);
      if (eligiblePaths && !eligiblePaths.has(relativePlanPath(worktreePath, filePath))) continue;
      const stat = fs.statSync(filePath);
      if (!newest || stat.mtimeMs > newest.mtime) {
        newest = { name: fileName, mtime: stat.mtimeMs };
      }
    } catch {
      // File may have been deleted between readdir and stat
    }
  }

  if (!newest) return null;

  const filePath = path.join(plansDir, newest.name);
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return { content, fileName: newest.name, filePath, mtime: newest.mtime };
  } catch (e) {
    console.warn('[plans] Failed to read plan file:', e);
    return null;
  }
}

/** Reads the newest plan across multiple directories. */
function readNewestPlanFromDirs(
  worktreePath: string,
  plansDirs: string[],
  eligiblePaths?: ReadonlySet<string>,
): PlanFile | null {
  let best: ReturnType<typeof readNewestPlan> = null;
  for (const dir of plansDirs) {
    const result = readNewestPlan(worktreePath, dir, eligiblePaths);
    if (result && (!best || result.mtime > best.mtime)) {
      best = result;
    }
  }
  return best
    ? {
        content: best.content,
        fileName: best.fileName,
        relativePath: relativePlanPath(worktreePath, best.filePath),
      }
    : null;
}

/** Recover task-local plans missed before startup without importing unchanged
 * committed plans from the repository. Include ignored Claude plan files. */
async function readUncommittedPlan(
  worktreePath: string,
  plansDirs: string[],
): Promise<PlanFile | null> {
  const candidates = plansDirs.flatMap((dir) =>
    planFileNames(worktreePath, dir).map((name) =>
      relativePlanPath(worktreePath, path.join(dir, name)),
    ),
  );
  if (candidates.length === 0) return null;
  const { stdout } = await exec(
    'git',
    [
      '--literal-pathspecs',
      '--no-optional-locks',
      'status',
      '--porcelain=v1',
      '-z',
      '--ignored',
      '--untracked-files=all',
      '--no-renames',
      '--',
      ...candidates,
    ],
    { cwd: worktreePath, timeout: 5_000 },
  );
  const changedPaths = new Set(
    stdout
      .split('\0')
      .filter(Boolean)
      .map((entry) => entry.slice(3)),
  );
  return readNewestPlanFromDirs(worktreePath, plansDirs, changedPaths);
}

/** One plan publish to the renderer. */
interface PlanPublish {
  notify: Notify;
  taskId: string;
  plan: PlanFile | null;
  /** The plan was found already on disk rather than seen being written. The
   *  renderer shows it but must not open the canvas for it, or a leftover from
   *  an earlier session hijacks the column. Never `false`: an absent key and an
   *  undefined one both read as live, and only an explicit `false` would
   *  disturb the exact-payload assertions in the tests. */
  recovered?: true;
}

/** Sends plan content for a task to the renderer. */
function sendPlanContent({ notify, taskId, plan, recovered }: PlanPublish): void {
  if (plan) {
    notify(IPC.PlanContent, { taskId, ...plan, recovered });
  } else {
    notify(IPC.PlanContent, {
      taskId,
      content: null,
      fileName: null,
      relativePath: null,
    });
  }
}

/** Does this plan sit directly inside one of these directories? */
function isPlanInDirs(
  worktreePath: string,
  dirs: readonly string[],
  plan: PlanFile | null,
): boolean {
  if (!plan) return false;
  const planDir = path.resolve(path.dirname(path.join(worktreePath, plan.relativePath)));
  return dirs.some((dir) => path.resolve(dir) === planDir);
}

/** Start watching a single directory. Returns the watcher or null on failure. */
function watchDir(worktreePath: string, dir: string, onChange: () => void): fs.FSWatcher | null {
  try {
    // macOS may deliver events for writes that predate the watch. Only a
    // change from the files seen on attachment is a live edit.
    const versions = new Map<string, bigint>();
    const version = (name: string) => {
      try {
        const stat = fs.lstatSync(path.join(dir, name), { bigint: true });
        return stat.isFile() ? stat.ctimeNs : undefined;
      } catch {
        // A deleted or inaccessible file is no longer a plan candidate.
        return undefined;
      }
    };
    for (const name of planFileNames(worktreePath, dir)) {
      const current = version(name);
      if (current !== undefined) versions.set(name, current);
    }
    const checkChanges = (fileName: string | null) => {
      const names =
        fileName === null
          ? new Set([...versions.keys(), ...planFileNames(worktreePath, dir)])
          : [fileName];
      for (const name of names) {
        if (!isPlanFile(worktreePath, dir, name)) continue;
        const current = version(name);
        if (versions.get(name) === current) continue;
        if (current === undefined) versions.delete(name);
        else versions.set(name, current);
        onChange();
      }
    };
    const watcher = fs.watch(dir, (_event, name) => checkChanges(name));
    // Reconcile writes made while the native watch was being attached.
    const initialCheck = setImmediate(() => checkChanges(null));
    watcher.once('close', () => clearImmediate(initialCheck));
    watcher.on('error', (err) => {
      console.warn(`Plan watcher error for ${dir}:`, err);
    });
    return watcher;
  } catch (err) {
    console.warn(`Failed to watch plan directory ${dir}:`, err);
    return null;
  }
}

/** Poll for plan directories that don't exist yet; start watching them when they appear. */
function startDirPolling(
  taskId: string,
  entry: PlanWatcher,
  onChange: (attached?: readonly string[]) => void,
): void {
  if (entry.watchedDirs.size === entry.plansDirs.length) return;

  entry.pollTimer = setInterval(() => {
    const current = watchers.get(taskId);
    if (!current) return;

    const attached: string[] = [];
    for (const dir of current.plansDirs) {
      if (current.watchedDirs.has(dir)) continue;
      if (!fs.existsSync(dir)) continue;
      const watcher = watchDir(current.worktreePath, dir, onChange);
      if (watcher) {
        current.fsWatchers.push(watcher);
        current.watchedDirs.add(dir);
        attached.push(dir);
      }
    }

    if (attached.length > 0) onChange(attached);

    if (current.watchedDirs.size === current.plansDirs.length && current.pollTimer) {
      clearInterval(current.pollTimer);
      current.pollTimer = null;
    }
  }, DIR_POLL_INTERVAL);
}

/**
 * Watches plan directories for changes.
 * Monitors `.claude/plans/`, `docs/plans/`, and named plan files at the worktree root.
 * Directories that don't exist yet are polled periodically and watched
 * as soon as they appear (e.g. when an agent creates `docs/plans/`).
 * On change (debounced 200ms), reads the newest `.md` file by mtime
 * across all directories and sends it to the renderer via IPC.PlanContent.
 * The plan found on disk at startup is marked `recovered` so the renderer
 * shows it without opening the canvas.
 */
export function startPlanWatcher(notify: Notify, taskId: string, worktreePath: string): void {
  stopPlanWatcher(taskId);

  const plansDirs = PLAN_DIRS.map((rel) => path.join(worktreePath, rel));
  const claudePlansDir = path.join(worktreePath, '.claude', 'plans');
  fs.mkdirSync(claudePlansDir, { recursive: true });

  const entry: PlanWatcher = {
    fsWatchers: [],
    timeout: null,
    pollTimer: null,
    worktreePath,
    plansDirs,
    watchedDirs: new Set(),
  };

  let changedSinceStart = false;
  let sawWrite = false;
  let attachedDirs: string[] = [];
  const onChange = (attached?: readonly string[]) => {
    changedSinceStart = true;
    if (attached) attachedDirs.push(...attached);
    else sawWrite = true;
    const current = watchers.get(taskId);
    if (!current) return;
    if (current.timeout) clearTimeout(current.timeout);
    current.timeout = setTimeout(() => {
      current.timeout = null;
      const plan = readNewestPlanFromDirs(current.worktreePath, current.plansDirs);
      const fromAttachOnly = !sawWrite;
      const dirs = attachedDirs;
      sawWrite = false;
      attachedDirs = [];
      // A plan directory that only just appeared can hold plans from earlier
      // sessions, and the agent may have created it a step before writing into
      // it. Only a plan actually inside it is news; anything else is already out.
      if (fromAttachOnly && !isPlanInDirs(current.worktreePath, dirs, plan)) return;
      sendPlanContent({ notify, taskId, plan });
    }, 200);
  };

  for (const dir of plansDirs) {
    if (!fs.existsSync(dir)) continue;
    const watcher = watchDir(worktreePath, dir, onChange);
    if (watcher) {
      entry.fsWatchers.push(watcher);
      entry.watchedDirs.add(dir);
    }
  }

  watchers.set(taskId, entry);
  startDirPolling(taskId, entry, onChange);
  void readUncommittedPlan(worktreePath, plansDirs)
    .then((plan) => {
      // A live event or a replacement watcher takes precedence over this startup read.
      if (plan && watchers.get(taskId) === entry && !changedSinceStart)
        sendPlanContent({ notify, taskId, plan, recovered: true });
    })
    .catch((error: unknown) => console.warn('[plans] Failed to recover existing plan:', error));
}

/** Stops and removes the plan watcher for a given task. */
export function stopPlanWatcher(taskId: string): void {
  const entry = watchers.get(taskId);
  if (!entry) return;
  if (entry.timeout) clearTimeout(entry.timeout);
  if (entry.pollTimer) clearInterval(entry.pollTimer);
  for (const w of entry.fsWatchers) {
    w.close();
  }
  watchers.delete(taskId);
}

/** Read a specific plan file from a worktree, or the newest if no name given. */
export function readPlanForWorktree(worktreePath: string, fileName?: string): PlanFile | null {
  const plansDirs = PLAN_DIRS.map((rel) => path.join(worktreePath, rel));

  if (fileName) {
    for (const dir of plansDirs) {
      if (!isPlanFile(worktreePath, dir, fileName)) continue;
      const filePath = path.join(dir, fileName);
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        return { content, fileName, relativePath: relativePlanPath(worktreePath, filePath) };
      } catch {
        // Not in this directory
      }
    }
    return null;
  }

  return readNewestPlanFromDirs(worktreePath, plansDirs);
}

/** Stops all plan watchers. */
export function stopAllPlanWatchers(): void {
  for (const taskId of watchers.keys()) {
    stopPlanWatcher(taskId);
  }
}
