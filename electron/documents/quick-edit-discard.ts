/**
 * Cleanup for quick edits opened just to read or tweak a file: once closed,
 * a copy that holds nothing the original lacks is deleted, so opening a file
 * leaves no trace unless something worth keeping was made there.
 */
import fs from 'fs';
import path from 'path';
import { ANNOTATIONS_REL_PATH } from './annotations.js';
import { flushQuickEdit, quickEditBase, stopQuickEditSync, syncedRecord } from './quick-edit.js';

const RUNS_REL_PATH = path.join('.parallel', 'runs');
const TOUR_NOTES_REL_PATH = path.join('.parallel', 'tour-notes.json');

/** Comments, proposals or tour notes: what exists only in the copy. Unreadable counts as kept. */
function holdsWork(root: string): boolean {
  if (fs.existsSync(path.join(root, TOUR_NOTES_REL_PATH))) return true;
  const runs = path.join(root, RUNS_REL_PATH);
  if (fs.existsSync(runs) && fs.readdirSync(runs).length > 0) return true;
  const annotations = path.join(root, ANNOTATIONS_REL_PATH);
  if (!fs.existsSync(annotations)) return false;
  try {
    const file = JSON.parse(fs.readFileSync(annotations, 'utf8')) as { annotations?: unknown };
    return !Array.isArray(file.annotations) || file.annotations.length > 0;
  } catch {
    // A file that cannot be read may still hold comments; never delete those.
    return true;
  }
}

const AGENT_SETTINGS_FILES = new Set(['settings.json', 'settings.local.json']);

/** `{}`, or only the plans folder the app points the agent at (`ensurePlansDirectory`). */
function isAppWrittenSettings(file: string): boolean {
  try {
    const settings: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return false;
    return Object.entries(settings).every(
      ([key, value]) => key === 'plansDirectory' && value === './.claude/plans',
    );
  } catch {
    // Unreadable or half-written: may hold the user's settings, so keep it.
    return false;
  }
}

/**
 * Only what starting an agent leaves in `.claude`: the app's settings files and
 * an empty plans folder. A plan, the user's own settings or anything else is work.
 */
function holdsOnlyAgentSetup(dir: string): boolean {
  return fs.readdirSync(dir, { withFileTypes: true }).every((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.name === 'plans' && entry.isDirectory())
      return fs.readdirSync(entryPath).length === 0;
    return (
      AGENT_SETTINGS_FILES.has(entry.name) && entry.isFile() && isAppWrittenSettings(entryPath)
    );
  });
}

/** The copy's document matches what the original last received, so deleting it loses no edit. */
function copyIsSynced(root: string): boolean {
  const record = syncedRecord(root);
  if (!fs.existsSync(record)) return false;
  const synced = fs.readFileSync(record);
  const entries = fs.readdirSync(root, { withFileTypes: true });
  // Setup makes only the repository, the app's folder and the document; anything
  // else (say, files an agent wrote) exists nowhere but here. An agent that was
  // started but never asked anything leaves only its setup in `.claude`.
  const extra = entries.filter(
    (e) =>
      e.name !== '.git' &&
      e.name !== '.parallel' &&
      !e.isFile() &&
      !(e.name === '.claude' && e.isDirectory() && holdsOnlyAgentSetup(path.join(root, e.name))),
  );
  const docs = entries.filter((e) => e.isFile());
  return (
    extra.length === 0 &&
    docs.length === 1 &&
    fs.readFileSync(path.join(root, docs[0].name)).equals(synced)
  );
}

/**
 * Writes a quick edit's last edit to the original, then stops its sync and
 * deletes the copy, unless it holds work of its own or an edit the original
 * never got. A copy that is kept stays in step. Returns whether it deleted.
 * Clash files beside the copy stay.
 */
export function discardUnusedQuickEdit(dataDir: string, projectRoot: string): boolean {
  const root = path.resolve(projectRoot);
  if (path.dirname(root) !== quickEditBase(dataDir)) throw new Error('That is not a quick edit.');
  const doomed = `${root}.discarding`;
  // Gone already, or renamed by a delete that failed halfway: nothing is left to keep.
  if (fs.existsSync(root)) {
    if (!flushQuickEdit(root) || holdsWork(root) || !copyIsSynced(root)) return false;
    stopQuickEditSync(root);
    // Renamed first, so a copy is whole or gone: a folder held open (Windows) throws
    // here, before anything is deleted, and reopening finds the copy intact.
    fs.rmSync(doomed, { recursive: true, force: true });
    fs.renameSync(root, doomed);
  }
  fs.rmSync(syncedRecord(root), { force: true });
  fs.rmSync(doomed, { recursive: true, force: true });
  return true;
}
