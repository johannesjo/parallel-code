import fs from 'fs';
import path from 'path';

/**
 * Worktrees share the main checkout's `node_modules` via symlinks. A single
 * whole-directory symlink breaks dev tooling: Vite 5+ writes its bundled TS
 * config to `node_modules/.vite-temp/` and its dep-optimizer cache to
 * `node_modules/.vite/`, and those writes resolve through the symlink into the
 * main checkout — which agent sandboxes mount read-only (EROFS). So
 * `node_modules` is materialized as a real per-worktree directory containing
 * one symlink per package (pnpm-style layout): reads still resolve to the main
 * checkout, while root-level cache dirs are created as real, writable,
 * per-worktree directories.
 *
 * Only single packages are linked, never a directory or file a package
 * manager writes into. Package managers resolve paths through a linked
 * directory, so `npm install` in a worktree whose `@scope` or `.bin` was a
 * link renamed and emptied the main checkout's packages and wrote bins into
 * it. Those directories are real here and link their children instead; npm
 * then only renames or removes the links themselves, turning the worktree
 * into a private install.
 */

/**
 * Dot-entries are never linked (`.bin` is a container, handled separately).
 * Tool caches (`.vite`, `.vite-temp`, `.cache`, …) then get their own writable
 * per-worktree copy. Package-manager state is written in place too: npm's
 * hidden lockfile, pnpm's `.modules.yaml` and its `.pnpm` virtual store, into
 * which `pnpm add` installs and whose packages' dependency links a lockfile
 * change re-points, and yarn's install state. Packages still resolve without
 * it: a worktree link to a top-level pnpm package resolves through the main
 * checkout's own link into its `.pnpm`. Missing state only means the package
 * manager makes a private install in the worktree (shown for npm and pnpm by
 * real-install tests; yarn is not tested). One cost: bin shims written by
 * `pnpm add` point into `.pnpm` and fail in the worktree until it installs;
 * a full `pnpm install` writes shims that go through the top-level links.
 */
function isLinkableEntry(name: string): boolean {
  return !name.startsWith('.');
}

/**
 * Top-level directories npm installs into — scope directories and `.bin`.
 * They are real directories in the worktree whose children are linked.
 */
function isContainerEntry(name: string): boolean {
  return name.startsWith('@') || name === '.bin';
}

/** lstat that treats a missing or unreadable path as absent. */
function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/** readlink that treats a missing or non-symlink path as absent. */
function readlinkOrNull(p: string): string | null {
  try {
    return fs.readlinkSync(p);
  } catch {
    return null;
  }
}

/** Resolve a symlink destination against the link's parent directory. */
function resolveLinkDest(linkPath: string, dest: string): string {
  return path.resolve(path.dirname(linkPath), dest);
}

/** realpath that treats a missing or unresolvable path as absent. */
export function realpathOrNull(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** A source directory, held lexically and canonically for link comparison. */
interface LinkSource {
  lexical: string;
  canonical: string | null;
}

function linkSource(dir: string): LinkSource {
  return { lexical: path.resolve(dir), canonical: realpathOrNull(dir) };
}

/**
 * Whether the symlink at `linkPath` is one of ours: a link to the entry
 * `name` inside the source directory. Compares lexically first, then via
 * realpath of the destination's parent — a repo opened through a symlinked
 * path bakes that alias into its links while `git rev-parse` reports the
 * canonical root, and both must count as the same source. Comparing only the
 * parent (not the full destination) keeps pnpm sources matchable, whose
 * entries realpath into `.pnpm/`.
 */
function isEntryLinkInto(source: LinkSource, linkPath: string, name: string): boolean {
  const dest = readlinkOrNull(linkPath);
  if (dest === null) return false;
  const resolved = resolveLinkDest(linkPath, dest);
  if (path.basename(resolved) !== name) return false;
  if (path.dirname(resolved) === source.lexical) return true;
  return source.canonical !== null && realpathOrNull(path.dirname(resolved)) === source.canonical;
}

/**
 * Idempotently make `targetDir` a real directory of per-entry symlinks into
 * `sourceDir`, with scope directories and `.bin` as real directories of
 * per-child symlinks. Migrates legacy links to the whole tree or to a whole
 * scope directory or `.bin`, adds links for entries new in the source, and
 * prunes links left dangling by entries removed from the source or no longer
 * linked (legacy links to package-manager state). Real (non-symlink) entries
 * in the target — tool caches, worktree-local installs — are never touched.
 * Failures are logged per entry and never thrown; a partially linked tree
 * still resolves for the entries that succeeded.
 *
 * Callers are responsible for only pointing this at a `node_modules` they
 * manage (see `isManagedNodeModules`) — an existing symlink at `targetDir` is
 * replaced unconditionally.
 *
 * Returns whether `targetDir` is now a managed tree; false means nothing was
 * materialized (no source, or the target could not be prepared).
 */
export function ensureNodeModulesEntryLinks(sourceDir: string, targetDir: string): boolean {
  let sourceEntries: string[];
  try {
    sourceEntries = fs.readdirSync(sourceDir);
  } catch (err) {
    // No node_modules in the source (yet) is normal; anything else is not.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`Failed to read ${sourceDir}:`, err);
    }
    return false;
  }

  if (lstatOrNull(targetDir)?.isSymbolicLink()) {
    try {
      fs.unlinkSync(targetDir);
    } catch (err) {
      console.warn(`Failed to remove node_modules symlink at ${targetDir}:`, err);
      return false;
    }
  }

  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    console.warn(`Failed to create ${targetDir}:`, err);
    return false;
  }

  const containers = new Set(sourceEntries.filter(isContainerEntry));
  // Also revisit containers the source dropped, so their links get pruned.
  for (const entry of readDirsOrEmpty(targetDir)) {
    if (isContainerEntry(entry.name)) containers.add(entry.name);
  }
  for (const name of containers) ensureContainerLinks(sourceDir, targetDir, name);

  const links = sourceEntries.filter((name) => isLinkableEntry(name) && !isContainerEntry(name));
  return syncEntryLinks(sourceDir, targetDir, links);
}

/**
 * Make `targetDir/name` a real directory linking each child of the source's
 * container `name`. A legacy link to the whole container is replaced; a
 * foreign link or a file in its place is left alone.
 */
function ensureContainerLinks(sourceDir: string, targetDir: string, name: string): void {
  const source = path.join(sourceDir, name);
  const target = path.join(targetDir, name);
  const stat = lstatOrNull(target);
  if (stat?.isSymbolicLink()) {
    if (!isEntryLinkInto(linkSource(sourceDir), target, name)) return;
    try {
      fs.unlinkSync(target);
    } catch (err) {
      console.warn(`Failed to remove node_modules symlink at ${target}:`, err);
      return;
    }
  } else if (stat && !stat.isDirectory()) {
    return;
  }

  let children: string[] = [];
  try {
    fs.mkdirSync(target, { recursive: true });
    children = fs.readdirSync(source);
  } catch (err) {
    // A container the source dropped prunes to empty; any other failure must
    // not, or a transient error would delete live links.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`Failed to link node_modules entry '${name}':`, err);
      return;
    }
  }
  // Dot-children are npm's retired-package backups, never packages or bins.
  syncEntryLinks(
    source,
    target,
    children.filter((child) => !child.startsWith('.')),
  );
}

/**
 * Link each `wanted` source entry that `targetDir` lacks, then prune the
 * links into the source whose entries are no longer wanted. Returns false
 * when `targetDir` can't be read.
 */
function syncEntryLinks(sourceDir: string, targetDir: string, wanted: string[]): boolean {
  let targetEntries: fs.Dirent[];
  try {
    targetEntries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    console.warn(`Failed to readdir ${targetDir}:`, err);
    return false;
  }
  const present = new Set(targetEntries.map((entry) => entry.name));

  for (const name of wanted) {
    if (present.has(name)) continue;
    try {
      // Relative links survive the repo being moved or reached through a
      // different path alias.
      const dest = path.relative(targetDir, path.join(sourceDir, name));
      fs.symlinkSync(dest, path.join(targetDir, name));
    } catch (err) {
      console.warn(`Failed to link node_modules entry '${name}':`, err);
    }
  }

  pruneUnwantedEntryLinks(sourceDir, targetDir, new Set(wanted), targetEntries);
  return true;
}

/**
 * Remove links for entries that are gone from the source or no longer linked
 * (a legacy link to package-manager state such as `.pnpm`). Only links that
 * provably point into the source are deleted — a foreign symlink the worktree
 * created is kept, dangling or not. Links named after a wanted source entry are
 * never pruned, so a dangling entry *in the source* doesn't churn (and a
 * transient error probing the source can't delete a live link, which an
 * existence check would).
 */
function pruneUnwantedEntryLinks(
  sourceDir: string,
  targetDir: string,
  wanted: Set<string>,
  targetEntries: fs.Dirent[],
): void {
  const source = linkSource(sourceDir);
  for (const entry of targetEntries) {
    if (!entry.isSymbolicLink()) continue;
    if (wanted.has(entry.name)) continue;
    const linkPath = path.join(targetDir, entry.name);
    if (!isEntryLinkInto(source, linkPath, entry.name)) continue;
    try {
      fs.unlinkSync(linkPath);
    } catch (err) {
      console.warn(`Failed to prune node_modules entry '${entry.name}':`, err);
    }
  }
}

/**
 * State files a package manager writes into `node_modules` whenever it
 * installs, adds or removes packages: pnpm's, npm's hidden lockfile, yarn
 * berry's and yarn classic's. The app never creates them in a worktree — it
 * only makes links, `@scope`/`.bin` containers and tool caches — so a real one
 * means the worktree ran its own package manager.
 */
const PACKAGE_MANAGER_STATE = [
  '.modules.yaml',
  '.package-lock.json',
  '.yarn-state.yml',
  '.yarn-integrity',
];

/** Whether `dir` holds a real (non-link) package-manager state file. */
function hasOwnPackageManagerState(dir: string): boolean {
  return PACKAGE_MANAGER_STATE.some((name) => {
    const stat = lstatOrNull(path.join(dir, name));
    return stat !== null && !stat.isSymbolicLink();
  });
}

/** Whether `dir` holds no packages: nothing but dot-entries such as state and tool caches. */
function holdsNoPackages(dir: string): boolean {
  try {
    return fs.readdirSync(dir).every((name) => !isLinkableEntry(name));
  } catch {
    return false;
  }
}

/**
 * Whether `targetDir` is a `node_modules` this app manages against
 * `sourceDir`: the legacy whole-dir symlink to it, or a real directory with no
 * package-manager state of its own that holds at least one entry link into it
 * (at the top or inside a scope directory or `.bin`). A user-managed install
 * and a symlink to anywhere else both return false and must be left alone.
 * An install has no entry links after `npm install` or `npm ci`, but keeps
 * the untouched ones after `pnpm add` or `pnpm remove`; its state file marks
 * it either way, so a refresh can't relink a package the worktree removed.
 *
 * A directory without links also counts when neither side holds a package:
 * the source had nothing to link, as at the root of a pnpm workspace without
 * root dependencies, whose `node_modules` holds only pnpm's state. A tree
 * holding only caches while the source has packages stays unmanaged: the user
 * may not share `node_modules`, or be midway through their own install.
 */
export function isManagedNodeModules(sourceDir: string, targetDir: string): boolean {
  const stat = lstatOrNull(targetDir);
  if (!stat) return false;

  if (stat.isSymbolicLink()) {
    const dest = readlinkOrNull(targetDir);
    if (dest === null) return false;
    const resolved = resolveLinkDest(targetDir, dest);
    const source = linkSource(sourceDir);
    if (resolved === source.lexical) return true;
    return source.canonical !== null && realpathOrNull(resolved) === source.canonical;
  }
  if (!stat.isDirectory() || hasOwnPackageManagerState(targetDir)) return false;
  if (containsEntryLinkInto(sourceDir, targetDir, true)) return true;
  return holdsNoPackages(sourceDir) && holdsNoPackages(targetDir);
}

/**
 * Whether `targetDir` holds a link to a same-named entry of `sourceDir`,
 * also looking inside its containers when `inContainers` is set.
 */
function containsEntryLinkInto(
  sourceDir: string,
  targetDir: string,
  inContainers: boolean,
): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch {
    return false;
  }
  const source = linkSource(sourceDir);
  return entries.some((entry) => {
    const entryPath = path.join(targetDir, entry.name);
    if (entry.isSymbolicLink()) return isEntryLinkInto(source, entryPath, entry.name);
    if (!inContainers || !entry.isDirectory() || !isContainerEntry(entry.name)) return false;
    return containsEntryLinkInto(path.join(sourceDir, entry.name), entryPath, false);
  });
}

/**
 * How many directory levels below the repo root a package's own install is
 * looked for: `packages/plugin-dev/foo/node_modules` sits three levels down.
 * shortcut: fixed depth scan — read the workspace globs if deeper layouts show up.
 */
const NESTED_PACKAGE_MAX_DEPTH = 3;

function readDirsOrEmpty(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return [];
  }
}

/**
 * Package directories below `repoRoot` (relative paths) that have their own
 * real `node_modules`. Workspaces whose dependency versions conflict with the
 * root keep them in the package (e.g. `packages/core/node_modules/vitest`).
 * Symlinked directories are not followed, and dot-dirs and installs are not
 * descended into.
 */
function findNestedNodeModules(repoRoot: string): string[] {
  const found: string[] = [];
  const visit = (rel: string, depth: number) => {
    for (const entry of readDirsOrEmpty(path.join(repoRoot, rel))) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (lstatOrNull(path.join(repoRoot, childRel, 'node_modules'))?.isDirectory()) {
        found.push(childRel);
      }
      if (depth < NESTED_PACKAGE_MAX_DEPTH) visit(childRel, depth + 1);
    }
  };
  visit('', 1);
  return found;
}

/**
 * Give each workspace package in the worktree the same per-entry links into
 * its counterpart's `node_modules` in the main checkout; without them, tests
 * and type checks inside the package can't resolve its dependencies. Only
 * packages the worktree checked out are linked, and a package install the
 * worktree made itself is left alone.
 */
export function linkNestedNodeModules(repoRoot: string, worktreePath: string): void {
  for (const rel of findNestedNodeModules(repoRoot)) {
    if (!lstatOrNull(path.join(worktreePath, rel))?.isDirectory()) continue;
    const source = path.join(repoRoot, rel, 'node_modules');
    const target = path.join(worktreePath, rel, 'node_modules');
    if (lstatOrNull(target) && !isManagedNodeModules(source, target)) continue;
    ensureNodeModulesEntryLinks(source, target);
  }
}
