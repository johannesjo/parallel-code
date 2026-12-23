// Per-project app data that outlives tasks: one folder per project under the
// user data directory, written through a per-project queue so two
// read-modify-write updates cannot lose one another.

import fs from 'fs/promises';
import path from 'path';
import { warn as logWarn } from '../log.js';
import { atomicWriteFile } from '../mcp/atomic.js';

// Project ids are UUIDs today; the pattern also admits older ids, but never a
// dot or a separator, so a joined path cannot leave the projects folder.
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function validateProjectId(value: unknown): string {
  if (typeof value !== 'string' || !PROJECT_ID.test(value)) {
    throw new Error('projectId must be a project id');
  }
  return value;
}

/** `<root>/projects/<projectId>`; the id is validated first. */
export function projectDataDir(root: string, projectId: string): string {
  return path.join(root, 'projects', validateProjectId(projectId));
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Runs `work` after every earlier queued work for the same project folder has
 * settled. Reads that may set a corrupt file aside go through it too.
 */
export function queueProjectWork<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const prior = queues.get(dir) ?? Promise.resolve();
  const next = prior.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(dir, settled);
  void settled.then(() => {
    if (queues.get(dir) === settled) queues.delete(dir);
  });
  return next;
}

/**
 * Parses a JSON file. Missing reads as null. A file that does not parse is
 * renamed aside (`<name>.corrupt-<time>`) and reported, never left to be
 * replaced by an empty one that a later write would make permanent.
 */
export async function readJsonFile(file: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    await setAsideJsonFile(file);
    return null;
  }
}

/**
 * Renames a file this version cannot read out of the way, so the next write
 * starts afresh instead of overwriting what it could not understand.
 */
export async function setAsideJsonFile(file: string): Promise<void> {
  const aside = `${file}.corrupt-${Date.now()}`;
  await fs.rename(file, aside);
  logWarn('projects', 'Set aside an unreadable project data file', { file, aside });
}

export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await atomicWriteFile(file, JSON.stringify(value, null, 2));
}

interface ProjectMeta {
  /** The project's folder when the data was written; matches a re-added project. */
  path: string;
}

function metaFile(dir: string): string {
  return path.join(dir, 'project.json');
}

/** Records which folder the data belongs to. Call inside the project's queue. */
export async function writeProjectMeta(dir: string, projectPath: string): Promise<void> {
  const current = await readJsonFile(metaFile(dir));
  if ((current as Partial<ProjectMeta> | null)?.path === projectPath) return;
  await writeJsonFile(metaFile(dir), { path: projectPath } satisfies ProjectMeta);
}

/**
 * Gives a newly added project the data an earlier copy of it left behind: the
 * newest folder whose `project.json` names the same path and whose id belongs
 * to no current project is renamed to the new id. False when there is none,
 * or the new id already has data.
 */
export async function reattachProjectData(
  root: string,
  projectId: string,
  projectPath: string,
  currentProjectIds: readonly string[],
): Promise<boolean> {
  const target = projectDataDir(root, projectId);
  const parent = path.join(root, 'projects');
  let names: string[];
  try {
    names = await fs.readdir(parent);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  const current = new Set([...currentProjectIds, projectId]);
  let best: { dir: string; mtime: number } | null = null;
  for (const name of names) {
    if (current.has(name) || !PROJECT_ID.test(name)) continue;
    const dir = path.join(parent, name);
    const meta = (await readJsonFile(metaFile(dir)).catch(
      () => null,
    )) as Partial<ProjectMeta> | null;
    if (meta?.path !== projectPath) continue;
    const mtime = (await fs.stat(dir)).mtimeMs;
    if (!best || mtime > best.mtime) best = { dir, mtime };
  }
  const source = best?.dir;
  if (!source) return false;
  return queueProjectWork(target, () =>
    queueProjectWork(source, async () => {
      try {
        await fs.access(target);
        return false;
      } catch {
        /* the new id has no data yet */
      }
      await fs.rename(source, target);
      return true;
    }),
  );
}

/** Deletes a project's folder after any queued writes, so a late write cannot recreate it. */
export function deleteProjectData(root: string, projectId: string): Promise<void> {
  const dir = projectDataDir(root, projectId);
  return queueProjectWork(dir, () => fs.rm(dir, { recursive: true, force: true }));
}
