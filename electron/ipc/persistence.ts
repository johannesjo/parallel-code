import fs from 'fs';
import path from 'path';
import { errMessage, warn as logWarn } from '../log.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { getUserDataDir } from '../user-data-dir.js';

/** Days to keep a backup of, besides that of the last save. */
const DAILY_BACKUPS = 7;

/** A saved state, or a backup of one, that cannot be opened. */
export interface UnreadableStateFile {
  file: string;
  reason: string;
}

/** What `openAppState` had to do because the newest state could not be opened. */
export interface RestoredState {
  /** Why it could not. */
  reason: string;
  /** When the backup now in its place was saved. */
  savedAt: Date;
  /** Where the files that could not be read are now. */
  keptAs: string[];
}

export type OpenedAppState =
  /** `json` is null on a new install. `restored` is set when it came from a backup. */
  | { json: string | null; restored?: RestoredState; unreadable?: undefined }
  /** There are saved states, but none that can be opened. */
  | { unreadable: UnreadableStateFile[] };

function getStatePath(): string {
  return path.join(getUserDataDir(), 'state.json');
}

function lastBackupPath(statePath: string): string {
  return `${statePath}.bak`;
}

function dailyBackupDir(statePath: string): string {
  return path.join(path.dirname(statePath), 'state-backups');
}

/** The daily backups there are, newest first. */
function dailyBackupPaths(statePath: string): string[] {
  const dir = dailyBackupDir(statePath);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .reverse()
    .map((name) => path.join(dir, name));
}

/** Throws unless `json` has the parts every state has, without which the app cannot open it. */
function assertAppState(json: string): void {
  const state: unknown = JSON.parse(json);
  const { tasks, taskOrder } = (state ?? {}) as { tasks?: unknown; taskOrder?: unknown };
  if (typeof tasks !== 'object' || tasks === null || !Array.isArray(taskOrder)) {
    throw new Error('It has no list of tasks');
  }
}

/** The state in `file`, or null when there is no such file. Throws when it cannot be opened. */
function readState(file: string): string | null {
  let json: string;
  try {
    json = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  assertAppState(json);
  return json;
}

/** Copies a state in one step. The copy keeps the time it was saved. */
function copyState(from: string, to: string): void {
  const { atime, mtime } = fs.statSync(from);
  const tmp = `${to}.tmp`;
  fs.copyFileSync(from, tmp);
  fs.utimesSync(tmp, atime, mtime);
  fs.renameSync(tmp, to);
}

/** Keeps the state about to be replaced, and the one that was there when the day began. */
function backUpState(statePath: string): void {
  if (!fs.existsSync(statePath)) return;
  try {
    copyState(statePath, lastBackupPath(statePath));
    const dir = dailyBackupDir(statePath);
    const today = path.join(dir, `state-${new Date().toISOString().slice(0, 10)}.json`);
    if (fs.existsSync(today)) return;
    fs.mkdirSync(dir, { recursive: true });
    copyState(statePath, today);
    for (const old of dailyBackupPaths(statePath).slice(DAILY_BACKUPS)) fs.unlinkSync(old);
  } catch (err) {
    // Saving matters more than its backup.
    logWarn('state', 'Could not back up the saved state', { err: errMessage(err) });
  }
}

export function saveAppState(json: string): void {
  assertAppState(json);
  const statePath = getStatePath();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  backUpState(statePath);
  atomicWriteFileSync(statePath, json);
}

/**
 * The saved state, or null when nothing was saved yet. Throws when it cannot be read:
 * passed off as a new install, an empty state would be saved over it.
 */
export function loadAppState(): string | null {
  const statePath = getStatePath();
  return readState(statePath) ?? readState(lastBackupPath(statePath));
}

/**
 * Renames files that cannot be read, so that no save replaces them, and returns their
 * new names. They may still be recoverable, or only be locked for the moment.
 */
export function setAsideState(files: readonly UnreadableStateFile[]): string[] {
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  const keptAs: string[] = [];
  for (const { file, reason } of files) {
    const aside = `${file}.unreadable-${time}`;
    try {
      fs.renameSync(file, aside);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    keptAs.push(aside);
    logWarn('state', 'Set aside a saved state that cannot be read', { file, aside, reason });
  }
  return keptAs;
}

/**
 * Opens the saved state at startup, before anything reads or saves it. One that cannot be
 * opened is set aside, and the newest backup that can be takes its place. When there is
 * none, every file stays as it is and the caller decides.
 */
export function openAppState(): OpenedAppState {
  const statePath = getStatePath();
  const lastBackup = lastBackupPath(statePath);
  let reason: string;
  try {
    const json = readState(statePath);
    if (json !== null) return { json };
    // A new install, or a user who deleted both to start over.
    if (!fs.existsSync(lastBackup)) return { json: null };
    reason = 'The file is missing';
  } catch (err) {
    reason = errMessage(err);
  }

  const badBackups: UnreadableStateFile[] = [];
  for (const backup of [lastBackup, ...dailyBackupPaths(statePath)]) {
    let json: string | null;
    try {
      json = readState(backup);
    } catch (err) {
      badBackups.push({ file: backup, reason: errMessage(err) });
      continue;
    }
    if (json === null) continue;
    try {
      return { json, restored: restoreState(statePath, reason, backup, json, badBackups) };
    } catch (err) {
      // A full disk, say. An older backup would not fare better, and this one is good.
      return { unreadable: [{ file: statePath, reason: errMessage(err) }] };
    }
  }
  return { unreadable: [{ file: statePath, reason }, ...badBackups] };
}

/** Puts a backup in the place of the state that could not be opened for `reason`. */
function restoreState(
  statePath: string,
  reason: string,
  backup: string,
  json: string,
  badBackups: readonly UnreadableStateFile[],
): RestoredState {
  const savedAt = fs.statSync(backup).mtime;
  // If this is interrupted, the last backup tells what is left from a new install. So there has
  // to be one first, and a damaged one goes last.
  const lastBackup = lastBackupPath(statePath);
  if (!fs.existsSync(lastBackup)) copyState(backup, lastBackup);
  const keptAs = setAsideState([{ file: statePath, reason }]);
  atomicWriteFileSync(statePath, json);
  keptAs.push(...setAsideState(badBackups));
  return { reason, savedAt, keptAs };
}

function getThemesDir(): string {
  return path.join(getUserDataDir(), 'themes');
}

const VALID_THEME_ID = /^[a-zA-Z0-9_-]+$/;

export function loadCustomThemeFiles(): { id: string; css: string }[] {
  const dir = getThemesDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => {
      const id = f.slice(0, -4);
      if (!VALID_THEME_ID.test(id)) return [];
      try {
        return [{ id, css: fs.readFileSync(path.join(dir, f), 'utf8') }];
      } catch {
        return [];
      }
    });
}

export function saveCustomThemeFile(id: string, css: string): void {
  const dir = getThemesDir();
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${id}.css`);
  const tmpPath = filePath + '.tmp';
  try {
    fs.writeFileSync(tmpPath, css, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* temp may not exist */
    }
    throw err;
  }
}

export function deleteCustomThemeFile(id: string): void {
  try {
    fs.unlinkSync(path.join(getThemesDir(), `${id}.css`));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
