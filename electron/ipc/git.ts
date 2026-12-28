import fs from 'fs';
import path from 'path';
import { debug as logDebug, errMessage, warn as logWarn } from '../log.js';
import {
  exec,
  failedOutput,
  GitStoppedError,
  MAX_BUFFER,
  plainPatchArgs,
  runGit,
} from './git-exec.js';
import { resolveCommit } from './git-merge-tree.js';
import { checkoutOperation, gitOperation } from './git-operations.js';
import { requireNoneIgnored } from './ignored-files.js';
import { switchTo } from './merge-checkout.js';
import { stageAll } from './sandboxed-git-ops.js';
import { filesWithOnlyPreamble, withoutPreamble } from '../mcp/preamble.js';
import { UNSEEN_FILES_ERROR } from '../shared/commit-errors.js';
import { originBranchState } from './git-origin-branch.js';
import {
  detectDiffBase,
  detectMainBranch,
  detectMergeBase,
  detectOneWayDiffRange,
  getCurrentBranchName,
  oneWayDiffRange,
  pinHead,
} from './git-diff-base.js';
import {
  parseWorktreeList,
  safeRealpath,
  splitContentLines,
  worktreePathFor,
} from './git-worktree.js';
import { isNestedRepoRoot } from './nested-work.js';
import { withCheckoutLock } from './repo-lock.js';
import type {
  ChangedFile,
  CommitInfo,
  FileDiffResult,
  ImportableWorktree,
  UncommittedFile,
  WorktreeStatus,
} from './shared-types.js';
import { uncommittedWork } from './unmerged-work.js';

export type { ChangedFile, CommitInfo, FileDiffResult, GitIgnoredEntry } from './shared-types.js';
export {
  blockingStatusLines,
  checkMergeStatus,
  mergeBaseIntoTask,
  mergeTask,
  pushTask,
  rebaseTask,
  resetBaseToUpstream,
  worktreeCleanupWarning,
} from './git-merge.js';
export {
  createWorktree,
  detectRepoGitPaths,
  getBranchWorktreePath,
  ensureClaudeSandboxFiles,
  ensureSandboxExcludesAt,
  ensureSymlinkExcludes,
  ensureWorktreeContainerExclude,
  ensureWorktreeContainerExcludeAt,
  getSymlinkCandidates,
  isValidSymlinkName,
  refreshWorktreeNodeModules,
  removeWorktree,
  requireUnlocked,
  worktreePathFor,
} from './git-worktree.js';

// `git diff` against the working tree refreshes stat-only changes by rewriting
// the index, which takes index.lock; an agent committing in the same worktree
// then fails with "index.lock: File exists". --no-optional-locks doesn't cover it.
const NO_INDEX_REFRESH = ['-c', 'diff.autoRefreshIndex=false'];

/** Git's well-known empty tree SHA — used to diff the initial commit against nothing. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const BINARY_SNIFF_BYTES = 8000;

/** Check if a file is binary by looking for null bytes in the first 8KB (same heuristic as git). */
async function isBinaryFile(filePath: string): Promise<boolean> {
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch {
    return true; // unreadable files are safer treated as binary
  }
  try {
    const buf = Buffer.alloc(BINARY_SNIFF_BYTES);
    const { bytesRead } = await fd.read(buf, 0, BINARY_SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } finally {
    await fd.close();
  }
}

// --- Internal helpers ---

/** Keep control characters and literal quotes on a single Git patch header line. */
function diffHeaderPath(filePath: string): string {
  const escaped = filePath.replace(
    /["\\\n\r\t]/g,
    (char) => '\\' + char.charCodeAt(0).toString(8).padStart(3, '0'),
  );
  return escaped === filePath ? filePath : `"${escaped}"`;
}

/** Parse combined `git diff --raw --numstat -z` output into status and numstat maps. */
function parseDiffRawNumstat(output: string): {
  statusMap: Map<string, string>;
  numstatMap: Map<string, [number, number]>;
  previousPathMap: Map<string, string>;
} {
  const statusMap = new Map<string, string>();
  const numstatMap = new Map<string, [number, number]>();
  const previousPathMap = new Map<string, string>();
  const numstatPaths = new Set<string>();

  const fields = output.split('\0');
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    if (!field) continue;

    if (field.startsWith(':')) {
      const statusLetter = field.split(/\s+/).pop()?.charAt(0) ?? 'M';
      const firstPath = fields[++index] ?? '';
      if (statusLetter === 'R' || statusLetter === 'C') {
        const destinationPath = fields[++index] ?? '';
        if (destinationPath) {
          statusMap.set(destinationPath, statusLetter);
          if (firstPath) previousPathMap.set(destinationPath, firstPath);
        }
      } else if (firstPath) {
        statusMap.set(firstPath, statusLetter);
      }
      continue;
    }

    const firstTab = field.indexOf('\t');
    const secondTab = firstTab < 0 ? -1 : field.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;

    let destinationPath = field.slice(secondTab + 1);
    if (!destinationPath) {
      const previousPath = fields[++index] ?? '';
      destinationPath = fields[++index] ?? '';
      if (destinationPath && previousPath && !previousPathMap.has(destinationPath)) {
        previousPathMap.set(destinationPath, previousPath);
      }
    }
    if (!destinationPath) continue;
    numstatPaths.add(destinationPath);

    // Binary files report `-\t-`; they keep their raw status without line counts.
    const added = Number.parseInt(field.slice(0, firstTab), 10);
    const removed = Number.parseInt(field.slice(firstTab + 1, secondTab), 10);
    if (Number.isFinite(added) && Number.isFinite(removed)) {
      numstatMap.set(destinationPath, [added, removed]);
    }
  }

  // Without the index refresh (NO_INDEX_REFRESH), --raw also lists files whose
  // stat changed but content didn't; --numstat compares content and omits them.
  for (const p of statusMap.keys()) {
    if (!numstatPaths.has(p)) {
      statusMap.delete(p);
      previousPathMap.delete(p);
    }
  }

  return { statusMap, numstatMap, previousPathMap };
}

export function changedFilesFromMaps(opts: {
  statusMap: Map<string, string>;
  numstatMap: Map<string, [number, number]>;
  previousPathMap?: Map<string, string>;
  committed: boolean | ((filePath: string) => boolean);
  sort?: boolean;
}): ChangedFile[] {
  const files: ChangedFile[] = [];
  const seen = new Set<string>();
  const committedFor = (filePath: string) =>
    typeof opts.committed === 'function' ? opts.committed(filePath) : opts.committed;

  for (const [p, [added, removed]] of opts.numstatMap) {
    seen.add(p);
    files.push({
      path: p,
      previous_path: opts.previousPathMap?.get(p),
      lines_added: added,
      lines_removed: removed,
      status: opts.statusMap.get(p) ?? 'M',
      committed: committedFor(p),
    });
  }

  for (const [p, status] of opts.statusMap) {
    if (seen.has(p)) continue;
    files.push({
      path: p,
      previous_path: opts.previousPathMap?.get(p),
      lines_added: 0,
      lines_removed: 0,
      status,
      committed: committedFor(p),
    });
  }

  if (opts.sort !== false) files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

interface LineCountEntry {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  lines: number;
}

// The changed-files poll recounts every untracked file each tick; an agent's
// new directory would otherwise be re-read in full every few seconds.
// shortcut: cleared wholesale at the cap — LRU if large worktrees thrash it.
const lineCountCache = new Map<string, LineCountEntry>();
const LINE_COUNT_CACHE_MAX = 5_000;

const NEWLINE = 0x0a;

export async function countReadableTextLines(filePath: string): Promise<number> {
  try {
    // lstat: an untracked link would otherwise count, and read, the file it points at.
    const stat = await fs.promises.lstat(filePath);
    if (!stat.isFile() || stat.size >= MAX_BUFFER) return 0;
    const cached = lineCountCache.get(filePath);
    if (
      cached &&
      cached.size === stat.size &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.ctimeMs === stat.ctimeMs
    ) {
      return cached.lines;
    }
    // Same count as splitting the decoded text: UTF-8 never encodes another
    // character with a 0x0a byte, so counting raw newlines skips the decode.
    const buf = await fs.promises.readFile(filePath);
    let lines = 0;
    // Binary files count as zero, matching git numstat's `-` for tracked binaries
    // and the "Binary files differ" body the diff view shows for them.
    if (!buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      for (let i = buf.indexOf(NEWLINE); i !== -1; i = buf.indexOf(NEWLINE, i + 1)) lines++;
      if (buf.length > 0 && buf[buf.length - 1] !== NEWLINE) lines++;
    }
    if (lineCountCache.size >= LINE_COUNT_CACHE_MAX) lineCountCache.clear();
    lineCountCache.set(filePath, {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      lines,
    });
    return lines;
  } catch {
    return 0;
  }
}

// --- IPC command functions ---

export async function getMainBranch(projectRoot: string): Promise<string> {
  return detectMainBranch(projectRoot);
}

export async function getCurrentBranch(projectRoot: string): Promise<string> {
  return getCurrentBranchName(projectRoot);
}

/**
 * The commits that `git checkout` may go to with this name. It makes a branch that only a remote
 * has here as well. Of several remotes, it takes the one that `checkout.defaultRemote` names, or
 * refuses; all of them count here, which at worst stops a switch that would have been safe.
 */
async function commitsToCheckOut(cwd: string, branch: string): Promise<string[]> {
  const known =
    (await resolveCommit(cwd, `refs/heads/${branch}`)) ?? (await resolveCommit(cwd, branch));
  if (known) return [known];
  // shortcut: takes remotes to be fetched to refs/remotes/<name>/ — read remote.<name>.fetch if
  // someone fetches elsewhere, whose branches do not exist to this.
  const { stdout } = await exec('git', ['remote'], { cwd });
  const remotes = stdout.split(/\r?\n/).filter(Boolean);
  const commits = await Promise.all(
    remotes.map((remote) => resolveCommit(cwd, `refs/remotes/${remote}/${branch}`)),
  );
  return [...new Set(commits.filter((commit) => commit !== null))];
}

export async function checkoutBranch(projectRoot: string, branchName: string): Promise<void> {
  await gitOperation(projectRoot, null, async (signal) => {
    const commits = await commitsToCheckOut(projectRoot, branchName);
    if (commits.length === 0)
      throw new Error(
        `Branch "${branchName}" does not exist, here or on a remote. ` +
          'Pick another branch, or create this one first.',
      );
    for (const to of commits) {
      const move = { operation: 'reset' as const, from: 'HEAD', to, signal };
      await requireNoneIgnored(projectRoot, 'branch switch', move);
    }
    await switchTo(projectRoot, [branchName], { signal });
  });
}

export async function getBranches(projectRoot: string): Promise<string[]> {
  const { stdout } = await exec('git', ['branch', '--list', '--format=%(refname:short)'], {
    cwd: projectRoot,
  });
  return stdout
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean);
}

export async function getChangedFiles(
  worktreePath: string,
  baseBranch?: string,
): Promise<ChangedFile[]> {
  const headHash = await pinHead(worktreePath);

  // Use the picked merge-base as the stats anchor so the file list matches
  // the all-changes diff body, including tracked local edits on top of HEAD.
  const diffBase = await detectDiffBase(worktreePath, headHash, baseBranch).catch(() => ({
    sha: headHash,
    ref: headHash,
  }));

  let finalDiffStr = '';
  try {
    const { stdout } = await exec(
      'git',
      [...NO_INDEX_REFRESH, 'diff', '--raw', '--numstat', '-z', diffBase.sha],
      {
        cwd: worktreePath,
        maxBuffer: MAX_BUFFER,
      },
    );
    finalDiffStr = stdout;
  } catch {
    /* empty */
  }

  const {
    statusMap: finalStatusMap,
    numstatMap: finalNumstatMap,
    previousPathMap: finalPreviousPathMap,
  } = parseDiffRawNumstat(finalDiffStr);

  // git diff --raw --numstat <headHash> — tracked uncommitted changes (HEAD vs working tree).
  // NO_INDEX_REFRESH keeps it from taking index.lock while an agent commits.
  // git ls-files --others --exclude-standard — untracked files (no index lock needed).
  // Both commands run in parallel since they are independent.
  const [uncommittedResult, untrackedResult] = await Promise.all([
    // Measured from the head, the diff above already is this one.
    diffBase.sha === headHash
      ? { stdout: finalDiffStr }
      : exec('git', [...NO_INDEX_REFRESH, 'diff', '--raw', '--numstat', '-z', headHash], {
          cwd: worktreePath,
          maxBuffer: MAX_BUFFER,
        }).catch(() => ({ stdout: '' })),
    exec('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    }).catch(() => ({ stdout: '' })),
  ]);

  const { statusMap: uncommittedStatusMap, numstatMap: uncommittedNumstatMap } =
    parseDiffRawNumstat(uncommittedResult.stdout);

  const untrackedPaths = new Set<string>();
  for (const p of untrackedResult.stdout.split('\0')) {
    if (p) untrackedPaths.add(p);
  }

  const isCommitted = (p: string) =>
    !uncommittedNumstatMap.has(p) && !uncommittedStatusMap.has(p) && !untrackedPaths.has(p);

  const files = changedFilesFromMaps({
    statusMap: finalStatusMap,
    numstatMap: finalNumstatMap,
    previousPathMap: finalPreviousPathMap,
    committed: isCommitted,
    sort: false,
  });
  const seen = new Set(files.map((file) => file.path));

  // Untracked (new) files: count all lines as added
  for (const p of untrackedPaths) {
    if (seen.has(p)) continue;
    const added = await countReadableTextLines(path.join(worktreePath, p));
    files.push({ path: p, lines_added: added, lines_removed: 0, status: '?', committed: false });
  }

  files.sort((a, b) => {
    if (a.committed !== b.committed) return a.committed ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  return files;
}

async function buildUntrackedPseudoDiffs(worktreePath: string, pathPrefix = ''): Promise<string[]> {
  const parts: string[] = [];
  let stdout = '';
  try {
    const result = await exec('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    stdout = result.stdout;
  } catch {
    return parts;
  }

  for (const filePath of stdout.split('\0')) {
    if (!filePath) continue;
    const fullPath = path.join(worktreePath, filePath);
    const oldPath = diffHeaderPath('a/' + pathPrefix + filePath);
    const newPath = diffHeaderPath('b/' + pathPrefix + filePath);
    try {
      const stat = await fs.promises.lstat(fullPath);
      if (stat.isSymbolicLink()) {
        // Shown as Git stores a link, by its target: reading through it would put
        // whatever file it points at, outside the worktree too, into the diff.
        const target = await fs.promises.readlink(fullPath);
        parts.push(
          [
            `diff --git ${oldPath} ${newPath}`,
            'new file mode 120000',
            '--- /dev/null',
            `+++ ${newPath}`,
            '@@ -0,0 +1 @@',
            `+${target}`,
            '\\ No newline at end of file',
          ].join('\n') + '\n',
        );
        continue;
      }
      if (!stat.isFile() || stat.size >= MAX_BUFFER) continue;
      if (await isBinaryFile(fullPath)) {
        parts.push(
          `diff --git ${oldPath} ${newPath}\nnew file mode 100644\nBinary files /dev/null and ${newPath} differ\n`,
        );
        continue;
      }
      const content = await fs.promises.readFile(fullPath, 'utf8');
      const lines = splitContentLines(content);
      const pseudoLines: string[] = [];
      pseudoLines.push(`diff --git ${oldPath} ${newPath}`);
      pseudoLines.push('new file mode 100644');
      pseudoLines.push('--- /dev/null');
      pseudoLines.push(`+++ ${newPath}`);
      pseudoLines.push(`@@ -0,0 +1,${lines.length} @@`);
      for (const line of lines) {
        pseudoLines.push(`+${line}`);
      }
      parts.push(pseudoLines.join('\n') + '\n');
    } catch {
      /* skip unreadable files */
    }
  }
  return parts;
}

async function getUntrackedChangedFiles(
  worktreePath: string,
  seen: Set<string> = new Set(),
): Promise<ChangedFile[]> {
  let stdout = '';
  try {
    const result = await exec('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    stdout = result.stdout;
  } catch {
    return [];
  }

  const files: ChangedFile[] = [];
  for (const p of stdout.split('\0')) {
    if (!p || seen.has(p)) continue;
    seen.add(p);

    const added = await countReadableTextLines(path.join(worktreePath, p));
    files.push({ path: p, lines_added: added, lines_removed: 0, status: '?', committed: false });
  }
  return files;
}

export async function getDiffBaseSha(worktreePath: string, baseBranch?: string): Promise<string> {
  const headHash = await pinHead(worktreePath);
  const diffBase = await detectDiffBase(worktreePath, headHash, baseBranch).catch(() => ({
    sha: headHash,
    ref: headHash,
  }));
  return diffBase.sha;
}

export async function getAllFileDiffs(
  worktreePath: string,
  baseBranch?: string,
  pathPrefix = '',
): Promise<string> {
  const headHash = await pinHead(worktreePath);

  // For working-tree output, use the merge-base SHA as a single diff start
  // point. `git diff base...` would stop at HEAD and hide tracked local edits.
  const diffBase = await detectDiffBase(worktreePath, headHash, baseBranch).catch(() => ({
    sha: headHash,
    ref: headHash,
  }));

  let combinedDiff = '';
  try {
    const { stdout } = await exec(
      'git',
      [...NO_INDEX_REFRESH, 'diff', '-U3', ...plainPatchArgs(pathPrefix), diffBase.sha],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    combinedDiff = stdout;
  } catch {
    /* empty */
  }

  const untrackedParts = await buildUntrackedPseudoDiffs(worktreePath, pathPrefix);
  const parts = [combinedDiff, untrackedParts.join('')].filter((p) => p.length > 0);
  return parts.join('\n');
}

/** What uncommitted changes are compared with: HEAD, or nothing before the first commit. */
async function uncommittedBase(worktreePath: string): Promise<string> {
  const head = await pinHead(worktreePath);
  return head === 'HEAD' ? EMPTY_TREE : head;
}

export async function getUncommittedFileDiffs(
  worktreePath: string,
  pathPrefix = '',
): Promise<string> {
  const base = await uncommittedBase(worktreePath);

  // Diff against HEAD captures only tracked uncommitted changes (working tree
  // vs HEAD), excluding committed work. NO_INDEX_REFRESH keeps it from taking
  // index.lock while an agent commits.
  let combinedDiff = '';
  try {
    const { stdout } = await exec(
      'git',
      [...NO_INDEX_REFRESH, 'diff', '-U3', ...plainPatchArgs(pathPrefix), base],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    combinedDiff = stdout;
  } catch {
    /* empty */
  }

  const untrackedParts = await buildUntrackedPseudoDiffs(worktreePath, pathPrefix);
  const parts = [combinedDiff, untrackedParts.join('')].filter((p) => p.length > 0);
  return parts.join('\n');
}

/**
 * The uncommitted files, without one that only has the app's rules for a sub-task. A submodule
 * is there for any change in it, or `forCommit` just for what a commit takes: which of the
 * submodule's commits is checked out.
 */
export async function getUncommittedChangedFiles(
  worktreePath: string,
  forCommit = false,
): Promise<ChangedFile[]> {
  const base = await uncommittedBase(worktreePath);
  const submodules = forCommit ? ['--ignore-submodules=dirty'] : [];
  let diffStr = '';
  try {
    const { stdout } = await exec(
      'git',
      [...NO_INDEX_REFRESH, 'diff', '--raw', '--numstat', '-z', ...submodules, base],
      {
        cwd: worktreePath,
        maxBuffer: MAX_BUFFER,
      },
    );
    diffStr = stdout;
  } catch {
    /* empty */
  }

  const { statusMap, numstatMap, previousPathMap } = parseDiffRawNumstat(diffStr);
  const files = changedFilesFromMaps({
    statusMap,
    numstatMap,
    previousPathMap,
    committed: false,
    sort: false,
  });
  const seen = new Set(files.map((file) => file.path));

  files.push(...(await getUntrackedChangedFiles(worktreePath, seen)));
  files.sort((a, b) => a.path.localeCompare(b.path));
  const rules = await filesWithOnlyPreamble(worktreePath);
  return files.filter((file) => !rules.has(file.path));
}

export async function getAllFileDiffsFromBranch(
  projectRoot: string,
  branchName: string,
  baseBranch?: string,
): Promise<string> {
  const diffRange = await detectOneWayDiffRange(projectRoot, branchName, baseBranch);
  try {
    const { stdout } = await exec('git', ['diff', '-U3', ...plainPatchArgs(), diffRange], {
      cwd: projectRoot,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  } catch {
    return '';
  }
}

/** Read optional context for a current diff using the exact path reported by Git. */
export async function readDiffSource(worktreePath: string, filePath: string): Promise<string> {
  const root = await fs.promises.realpath(worktreePath);
  const target = path.resolve(root, filePath);
  const relative = path.relative(root, target);
  if (
    !relative ||
    path.isAbsolute(filePath) ||
    path.isAbsolute(relative) ||
    relative.split(path.sep).some((part) => part === '..' || part.toLowerCase() === '.git')
  )
    return '';

  // A diff can name a symlink or a file replaced since the diff was collected.
  if ((await fs.promises.realpath(target)) !== target) return '';
  const stat = await fs.promises.stat(target);
  if (!stat.isFile() || stat.size > MAX_BUFFER) return '';
  return fs.promises.readFile(target, 'utf8');
}

/** Whether a directory between the worktree and `filePath` is a link. */
async function hasLinkedParent(worktreePath: string, filePath: string): Promise<boolean> {
  for (let dir = path.dirname(filePath); dir !== '.'; dir = path.dirname(dir)) {
    if (path.dirname(dir) === dir) return true;
    // A directory that can't be read leaves nothing to read below it either.
    const stat = await fs.promises.lstat(path.join(worktreePath, dir)).catch(() => null);
    if (stat?.isSymbolicLink()) return true;
  }
  return false;
}

export async function getFileDiff(
  worktreePath: string,
  filePath: string,
  baseBranch?: string,
): Promise<FileDiffResult> {
  const headHash = await pinHead(worktreePath);
  const diffBase = await detectDiffBase(worktreePath, headHash, baseBranch).catch(() => ({
    sha: headHash,
    ref: headHash,
  }));
  const base = diffBase.sha;

  // Old content from merge-base (what existed when the branch was created)
  let oldContent = '';
  try {
    const { stdout } = await exec('git', ['show', `${base}:${filePath}`], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    oldContent = stdout;
  } catch {
    /* file didn't exist at merge-base — new file */
  }

  // New content: prefer committed content from HEAD, fall back to disk
  let newContent = '';
  let committedContent = '';
  let fileExistsOnDisk = false;
  let fileContentReadable = false;

  // Try reading committed content from git
  try {
    const { stdout } = await exec('git', ['show', `${headHash}:${filePath}`], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    committedContent = stdout;
  } catch {
    /* file not in HEAD — untracked or new */
  }

  // Read disk content
  const fullPath = path.join(worktreePath, filePath);
  let diskContent = '';
  let diskIsLink = false;
  try {
    const stat = await fs.promises.lstat(fullPath);
    if (await hasLinkedParent(worktreePath, filePath)) {
      // A directory swapped for a link: Git counts the file as deleted, and reading
      // through the link would show whatever it points at, outside the worktree too.
    } else if (stat.isSymbolicLink()) {
      // Git's content for a link is its target; `git show` gives the same for HEAD.
      fileExistsOnDisk = true;
      diskIsLink = true;
      diskContent = await fs.promises.readlink(fullPath);
      fileContentReadable = true;
    } else if (stat.isFile()) {
      fileExistsOnDisk = true;
      if (stat.size < MAX_BUFFER) {
        diskContent = await fs.promises.readFile(fullPath, 'utf8');
        fileContentReadable = true;
      }
    }
  } catch {
    /* file doesn't exist — deleted file */
  }

  // Detect uncommitted deletion: file tracked in HEAD but deleted locally
  const isUncommittedDeletion = !fileExistsOnDisk && committedContent !== '';

  // Select newContent based on file state
  const hasUncommittedChanges =
    committedContent && fileExistsOnDisk && fileContentReadable && diskContent !== committedContent;
  if (isUncommittedDeletion) {
    newContent = '';
    // File added in branch but deleted locally — show committed content as "old" side
    if (!oldContent && committedContent) {
      oldContent = committedContent;
    }
  } else if (hasUncommittedChanges) {
    newContent = diskContent;
  } else if (committedContent) {
    newContent = committedContent;
  } else {
    newContent = diskContent;
  }

  // Generate diff between merge-base and HEAD for committed files
  let diff = '';
  try {
    const diffRange = oneWayDiffRange(diffBase, headHash);
    const { stdout } = await exec('git', ['diff', ...plainPatchArgs(), diffRange, '--', filePath], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    if (stdout.trim()) diff = stdout;
  } catch {
    /* empty */
  }

  // Untracked/uncommitted file with no committed diff — build pseudo-diff from disk content
  // Only when content was actually readable (skip for files exceeding MAX_BUFFER)
  if (!diff && fileExistsOnDisk && !oldContent && fileContentReadable) {
    // Opening a link would read, or wait on, whatever it points at.
    if (!diskIsLink && (await isBinaryFile(fullPath))) {
      diff = `Binary files /dev/null and b/${filePath} differ`;
    } else {
      const lines = splitContentLines(newContent);
      const pseudoLines: string[] = [];
      pseudoLines.push(`--- /dev/null`);
      pseudoLines.push(`+++ b/${filePath}`);
      pseudoLines.push(`@@ -0,0 +1,${lines.length} @@`);
      for (const line of lines) {
        pseudoLines.push(`+${line}`);
      }
      diff = pseudoLines.join('\n') + '\n';
    }
  }

  // Uncommitted deletion with no committed diff — build deletion pseudo-diff
  if (!diff && isUncommittedDeletion && oldContent) {
    const lines = splitContentLines(oldContent);
    const pseudoLines: string[] = [];
    pseudoLines.push(`--- a/${filePath}`);
    pseudoLines.push(`+++ /dev/null`);
    pseudoLines.push(`@@ -1,${lines.length} +0,0 @@`);
    for (const line of lines) {
      pseudoLines.push(`-${line}`);
    }
    diff = pseudoLines.join('\n') + '\n';
  }

  return { diff, oldContent, newContent };
}

const UNREADABLE_WORKTREE_STATUS: WorktreeStatus = {
  has_committed_changes: false,
  has_uncommitted_changes: false,
  current_branch: null,
  base_branch: null,
};

/** Parse `git status --porcelain=v2 --branch` output. */
export function parseStatusV2(out: string): {
  currentBranch: string | null;
  headSha: string | null;
  hasUncommittedChanges: boolean;
} {
  let currentBranch: string | null = null;
  let headSha: string | null = null;
  let hasUncommittedChanges = false;
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length);
      currentBranch = head === '(detached)' ? null : head;
    } else if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length);
      // An unborn branch has no commit yet.
      headSha = oid === '(initial)' ? null : oid;
    } else if (line.length > 0 && !line.startsWith('#')) {
      hasUncommittedChanges = true;
    }
  }
  return { currentBranch, headSha, hasUncommittedChanges };
}

/**
 * Whether a commit in the worktree would have something of the task's to take. It takes no
 * repository inside it, so the worktree would never be clean, nor the rules the app gives a
 * sub-task in a file.
 */
export async function hasOwnChanges(worktreePath: string): Promise<boolean> {
  const status = async (...more: string[]) => {
    const args = ['--no-optional-locks', 'status', '--porcelain', '-z', ...more];
    const { stdout } = await exec('git', args, { cwd: worktreePath, maxBuffer: Infinity });
    return stdout.split('\0').filter(Boolean);
  };
  let changes = await status();
  // A new folder may hold nothing but a repository.
  if (changes.some((entry) => entry.startsWith('?? ') && entry.endsWith('/')))
    changes = await status('--untracked-files=all');
  if (changes.length === 0) return false;
  const rules = await filesWithOnlyPreamble(worktreePath);
  const isNestedRepo = (entry: string) =>
    entry.startsWith('?? ') && isNestedRepoRoot(worktreePath, entry.slice(3).replace(/\/$/, ''));
  return changes.some((entry) => !rules.has(entry.slice(3)) && !isNestedRepo(entry));
}

/** Commits that no branch but this one has, here or on a remote. None if it does not exist. */
async function countOwnCommits(worktreePath: string, branch: string): Promise<number> {
  const cwd = { cwd: worktreePath };
  const ref = `refs/heads/${branch}`;
  try {
    await exec('git', ['rev-parse', '--verify', '--quiet', ref], cwd);
  } catch {
    return 0;
  }
  const others = ['--not', `--exclude=${branch}`, '--branches', '--remotes'];
  const { stdout } = await exec('git', ['rev-list', '--count', ref, ...others], cwd);
  return Number(stdout);
}

/**
 * `taskBranch`, for a task about to close, is the branch that goes with it: its commits are
 * counted too while the worktree has another branch, or none, checked out.
 */
export async function getWorktreeStatus(
  worktreePath: string,
  baseBranch?: string,
  forTaskClose = false,
  taskBranch?: string,
): Promise<WorktreeStatus> {
  // Without its `.git`, git would answer for the checkout around it.
  if (!fs.existsSync(forTaskClose ? path.join(worktreePath, '.git') : worktreePath)) {
    return UNREADABLE_WORKTREE_STATUS;
  }
  // Whatever the settings hide. What a submodule holds, `findNestedWork` tells.
  const everything = forTaskClose ? ['--untracked-files=normal', '--ignore-submodules=dirty'] : [];
  let statusOut: string;
  try {
    // Polled every few seconds while agents run git in the same worktree:
    // skip status's opportunistic index refresh so it never takes index.lock
    // (agents would see "index.lock: File exists") or rewrites the index.
    // `--branch` also reports HEAD's branch and sha, saving two git spawns per
    // poll; `--no-ahead-behind` skips the upstream count this doesn't use.
    ({ stdout: statusOut } = await exec(
      'git',
      [
        '--no-optional-locks',
        'status',
        '--porcelain=v2',
        '--branch',
        '--no-ahead-behind',
        ...everything,
      ],
      { cwd: worktreePath, maxBuffer: forTaskClose ? Infinity : MAX_BUFFER },
    ));
  } catch {
    // Worktree removed between existsSync and exec (race condition)
    return UNREADABLE_WORKTREE_STATUS;
  }
  const { currentBranch, headSha, ...status } = parseStatusV2(statusOut);
  let hasUncommittedChanges = status.hasUncommittedChanges;
  let uncommittedFiles: UncommittedFile[] | undefined;
  if (forTaskClose) {
    // The very list that decides, once the task is merged, whether its worktree may go.
    uncommittedFiles = hasUncommittedChanges
      ? await uncommittedWork(worktreePath).catch(() => undefined)
      : [];
    hasUncommittedChanges = !uncommittedFiles || uncommittedFiles.length > 0;
  }
  // Started now so it overlaps the reads below instead of adding to the poll.
  const origin =
    currentBranch && headSha
      ? originBranchState(worktreePath, currentBranch, headSha)
      : Promise.resolve(undefined);

  // Resolved base branch name, so the frontend can tell "agent switched to a
  // feature branch" (adoptable) apart from "agent is sitting on main" (not).
  const resolvedBaseBranch = baseBranch ?? (await detectMainBranch(worktreePath).catch(() => null));

  // The head of the status snapshot, which the diff base then needn't look up.
  const head = headSha ?? 'HEAD';
  const mergeBase = await detectMergeBase(worktreePath, head, resolvedBaseBranch ?? undefined);
  // A head still on its base has no commits or changed lines of its own.
  const onBase = mergeBase === headSha;
  let hasCommittedChanges = false;
  if (!onBase) {
    try {
      // One commit is enough to answer "any?"; don't list the whole branch.
      const { stdout: logOut } = await exec(
        'git',
        ['log', '-1', '--format=%H', `${mergeBase}..${head}`],
        {
          cwd: worktreePath,
        },
      );
      hasCommittedChanges = logOut.trim().length > 0;
    } catch {
      /* ignore */
    }
  }

  // Finish and Close need actual branch history. The diff base above can omit
  // patch-equivalent commits and merges. Use the HEAD from the status snapshot.
  let hasCommitsAhead: boolean | undefined;
  if (forTaskClose && resolvedBaseBranch && headSha) {
    try {
      const cwd = { cwd: worktreePath };
      // Finish targets a branch. Git's shorthand lookup can prefer a same-named tag.
      const { stdout: symbolic } = await exec(
        'git',
        ['rev-parse', '--verify', '--symbolic-full-name', resolvedBaseBranch],
        cwd,
      );
      const ref = symbolic.trim();
      const baseRef =
        ref.startsWith('refs/heads/') || ref.startsWith('refs/remotes/')
          ? ref
          : `refs/heads/${resolvedBaseBranch}`;
      const { stdout } = await exec('git', ['rev-list', '-1', `${baseRef}..${headSha}`, '--'], cwd);
      hasCommitsAhead = stdout.trim().length > 0;
    } catch {
      // An unresolved base cannot establish that closing is safe.
    }
  }

  const taskBranchCommits =
    forTaskClose && taskBranch && taskBranch !== currentBranch
      ? await countOwnCommits(worktreePath, taskBranch)
      : undefined;

  const remote = await origin;
  return {
    ...(hasCommitsAhead !== undefined && { has_commits_ahead: hasCommitsAhead }),
    ...(taskBranchCommits !== undefined && { task_branch_commits: taskBranchCommits }),
    ...(remote && { remote: remote.state }),
    ...(remote?.divergence && { remote_divergence: remote.divergence }),
    has_committed_changes: hasCommittedChanges,
    has_uncommitted_changes: hasUncommittedChanges,
    ...(uncommittedFiles && { uncommitted_files: uncommittedFiles }),
    current_branch: currentBranch,
    base_branch: resolvedBaseBranch,
    head_sha: headSha,
    ...(onBase
      ? { lines_added: 0, lines_removed: 0 }
      : await countChangedLines(worktreePath, mergeBase, head)),
  };
}

/** Parse `git diff --shortstat` output, e.g. " 2 files changed, 5 insertions(+), 1 deletion(-)". */
function parseShortstat(out: string): { lines_added: number; lines_removed: number } {
  const added = /(\d+) insertions?\(\+\)/.exec(out);
  const removed = /(\d+) deletions?\(-\)/.exec(out);
  return {
    lines_added: added ? Number(added[1]) : 0,
    lines_removed: removed ? Number(removed[1]) : 0,
  };
}

/** Lines the branch's commits change since the merge base; uncommitted work counts once committed. */
async function countChangedLines(
  worktreePath: string,
  mergeBase: string,
  head: string,
): Promise<{ lines_added?: number; lines_removed?: number }> {
  try {
    // Tree to tree: never reads the working tree or the index an agent may be locking.
    // -M: a renamed file counts its edits, not its whole content twice.
    const { stdout } = await exec(
      'git',
      ['diff-tree', '-r', '-M', '--shortstat', mergeBase, head],
      {
        cwd: worktreePath,
        maxBuffer: MAX_BUFFER,
      },
    );
    return parseShortstat(stdout);
  } catch {
    // Unknown counts stay absent rather than claiming zero.
    return {};
  }
}

export async function listImportableWorktrees(projectRoot: string): Promise<ImportableWorktree[]> {
  if (!(await isGitRepo(projectRoot))) return [];

  const projectRealPath = safeRealpath(projectRoot);
  const { stdout } = await exec('git', ['worktree', 'list', '--porcelain'], {
    cwd: projectRoot,
    maxBuffer: MAX_BUFFER,
  });

  const candidates = parseWorktreeList(stdout).filter((entry) => {
    if (!entry.path || !entry.branchName || entry.detached) return false;
    return safeRealpath(entry.path) !== projectRealPath;
  });

  const results = await Promise.all(
    candidates.map(async (entry) => {
      try {
        const status = await getWorktreeStatus(entry.path);
        return {
          path: entry.path,
          branch_name: entry.branchName ?? '',
          has_committed_changes: status.has_committed_changes,
          has_uncommitted_changes: status.has_uncommitted_changes,
          app_created:
            safeRealpath(entry.path) ===
            safeRealpath(worktreePathFor(projectRoot, entry.branchName ?? '')),
        };
      } catch {
        return null;
      }
    }),
  );

  const filtered = results.filter((entry): entry is ImportableWorktree => entry !== null);

  filtered.sort(
    (a, b) => a.branch_name.localeCompare(b.branch_name) || a.path.localeCompare(b.path),
  );
  return filtered;
}

/**
 * Stage all changes and commit in a worktree. With `shownPaths`, the files a
 * person saw before a push publishes the commit, it adds no new file beyond
 * them, untracked or staged: it refuses before staging if one is there,
 * failing closed when git cannot list them, and unstages and refuses one that
 * appears while it stages. The rules the app gives a sub-task in a file stay
 * out. Resolves to the paths the commit changes, a moved file by both its
 * names.
 */
export function commitAll(
  worktreePath: string,
  message: string,
  shownPaths?: readonly string[],
): Promise<string[]> {
  return checkoutOperation(worktreePath, async (signal) => {
    // Git refuses to commit these, but staging would mark them resolved, conflict markers and all.
    const { marked, untouched } = await openConflicts(worktreePath);
    if (marked.length + untouched.length > 0) {
      const names = (files: string[]) => files.slice(0, 5).join(', ');
      const keep = untouched.length
        ? `. To keep ${names(untouched)} unchanged, stage ${untouched.length === 1 ? 'it' : 'them'} with "git add"`
        : '';
      throw new Error(
        `Resolve the merge conflicts in ${names([...marked, ...untouched])} first${keep}`,
      );
    }
    return withoutPreamble(worktreePath, () =>
      commitWorktree(worktreePath, message, signal, shownPaths),
    );
  });
}

async function commitWorktree(
  worktreePath: string,
  message: string,
  signal: AbortSignal,
  shownPaths?: readonly string[],
): Promise<string[]> {
  if (shownPaths) {
    const shown = new Set(shownPaths);
    const refuse = (paths: string[]) =>
      new Error(`${UNSEEN_FILES_ERROR}: ${paths.slice(0, 5).join(', ')}`);
    await unstageNestedRepos(worktreePath);
    // An untracked repository is listed as `dir/`.
    const untracked = (
      await gitPaths(worktreePath, ['ls-files', '-z', '--others', '--exclude-standard'])
    ).map((p) => p.replace(/\/$/, ''));
    const nested = untracked.filter((p) => isNestedRepoRoot(worktreePath, p));
    // Deleted since it was staged, a file was not in what is shown, and staging takes it out.
    const gone = new Set(await gitPaths(worktreePath, ['ls-files', '-z', '--deleted']));
    const stagedBefore = (await stagedAdditions(worktreePath)).filter((p) => !gone.has(p));
    // A file staged already is checked too: an agent can `git add` one after the read.
    const unseen = [...untracked, ...stagedBefore].filter(
      (p) => !shown.has(p) && !isNestedRepoRoot(worktreePath, p),
    );
    if (unseen.length > 0) throw refuse(unseen);
    const others = nested.map((p) => `:(exclude,literal)${p}`);
    await stageAll(worktreePath, ['.', ...others], { signal });
    const before = new Set(stagedBefore);
    const late = (await stagedAdditions(worktreePath)).filter(
      (p) => !before.has(p) && !shown.has(p),
    );
    if (late.length > 0) {
      try {
        for (let i = 0; i < late.length; i += 100) {
          await exec(
            'git',
            ['--literal-pathspecs', 'reset', '-q', '--', ...late.slice(i, i + 100)],
            {
              cwd: worktreePath,
            },
          );
        }
      } catch (err) {
        // Left staged, a file is refused at the next try all the same.
        logWarn('git', 'Could not unstage files that appeared during a commit', {
          err: String(err),
        });
      }
      throw refuse(late);
    }
  } else {
    await stageAll(worktreePath, [], { signal });
  }
  const staged = await stagedPaths(worktreePath);
  const head = await resolveCommit(worktreePath, 'HEAD');
  try {
    // Attached, a message such as `--sub` is not taken for an option by the rules
    // for folders a Docker agent writes.
    await runGit(['commit', `--message=${message}`], { cwd: worktreePath, signal });
  } catch (err) {
    // Stopped in a hook that runs after the commit, which is there then.
    const committed =
      err instanceof GitStoppedError && (await resolveCommit(worktreePath, 'HEAD')) !== head;
    if (!committed) throw new Error(failedOutput(err) || errMessage(err));
  }
  return staged;
}

/** Takes back the links to such repositories that an agent's `git add -A` staged. */
async function unstageNestedRepos(worktreePath: string): Promise<void> {
  const added = ['diff', '--cached', '--raw', '-z', '--no-renames', '--diff-filter=A'];
  const raw = await gitPaths(worktreePath, added);
  // `:<mode before> <mode> …`, each followed by its path.
  const links = raw.filter((_, i) => raw[i - 1]?.startsWith(':000000 160000 '));
  if (links.length === 0) return;
  const pathKeys = String.raw`^submodule\..*\.path$`;
  const submodules = await gitPaths(worktreePath, [
    'config',
    ...['--file', '.gitmodules', '-z', '--get-regexp', pathKeys],
  ]).then(
    (entries) => entries.map((entry) => entry.slice(entry.indexOf('\n') + 1)),
    // Git's answer when there is none.
    (): string[] => [],
  );
  const nested = links.filter((link) => !submodules.includes(link));
  if (nested.length === 0) return;
  await exec('git', ['--literal-pathspecs', 'reset', '-q', '--', ...nested], { cwd: worktreePath });
}

async function gitPaths(worktreePath: string, args: string[]): Promise<string[]> {
  const { stdout } = await exec('git', args, { cwd: worktreePath, maxBuffer: MAX_BUFFER });
  return stdout.split('\0').filter(Boolean);
}

/**
 * Unmerged files that nobody settled yet. Git lists a file as unmerged until it is staged, so
 * this goes by what git left in it: conflict markers, or, where it writes none (a binary file,
 * one that a side deleted, one marked `-merge`), one side's version, still untouched.
 */
async function openConflicts(
  worktreePath: string,
): Promise<{ marked: string[]; untouched: string[] }> {
  // `<mode> <blob> <stage>\t<path>`, with a stage for the base (1), ours (2) and theirs (3).
  const stages = (await gitPaths(worktreePath, ['ls-files', '-u', '-z'])).map((entry) => {
    const tab = entry.indexOf('\t');
    const [, blob, stage] = entry.slice(0, tab).split(' ');
    return { file: entry.slice(tab + 1), blob, stage };
  });
  // Git leaves ours, or theirs when ours is gone, so the last one written here counts.
  const left = new Map<string, string>();
  for (const wanted of ['1', '3', '2'])
    for (const { file, blob, stage } of stages) if (stage === wanted) left.set(file, blob);

  const marked: string[] = [];
  const untouched: string[] = [];
  for (const [file, blob] of left) {
    const at = path.join(worktreePath, file);
    const stat = await fs.promises.lstat(at).catch(() => null);
    // Deleted, which settles it too.
    if (!stat) continue;
    const text = stat.isFile() ? await fs.promises.readFile(at, 'utf8').catch(() => '') : '';
    // Attributes can ask for longer markers, or for a file in UTF-16, which has a NUL per letter.
    if (/^(?:<{7,}|>{7,}) /m.test(text.split('\0').join(''))) marked.push(file);
    // A link or a submodule has no text to compare, so only staging settles it.
    else if (!stat.isFile() || (await isBlob(worktreePath, file, blob))) untouched.push(file);
  }
  return { marked, untouched };
}

/** Whether a file still holds what git took from `blob`. */
async function isBlob(worktreePath: string, file: string, blob: string): Promise<boolean> {
  // As git would stage it, or as it is: a file stored with CRLF is left with it, but staged
  // with LF where git converts line endings.
  for (const filters of [[], ['--no-filters']]) {
    const args = ['hash-object', ...filters, '--', file];
    if ((await exec('git', args, { cwd: worktreePath })).stdout.trim() === blob) return true;
  }
  return false;
}

/** Files the index changes in HEAD; without rename detection, which would hide one. */
function stagedPaths(worktreePath: string, filter: readonly string[] = []): Promise<string[]> {
  return gitPaths(worktreePath, [
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    ...filter,
    '-z',
    'HEAD',
  ]);
}

const stagedAdditions = (worktreePath: string) => stagedPaths(worktreePath, ['--diff-filter=A']);

/** Discard all uncommitted changes in a worktree (keeps committed work). */
export async function discardUncommitted(worktreePath: string): Promise<void> {
  await withCheckoutLock(worktreePath, async () => {
    await runGit(['checkout', '.'], { cwd: worktreePath });
    await exec('git', ['clean', '-fd'], { cwd: worktreePath });
  });
}

export async function getBranchLog(worktreePath: string, baseBranch?: string): Promise<string> {
  const mergeBase = await detectMergeBase(worktreePath, 'HEAD', baseBranch);
  try {
    const { stdout } = await exec('git', ['log', `${mergeBase}..HEAD`, '--pretty=format:- %h %s'], {
      cwd: worktreePath,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  } catch {
    return '';
  }
}

export async function getChangedFilesFromBranch(
  projectRoot: string,
  branchName: string,
  baseBranch?: string,
): Promise<ChangedFile[]> {
  const diffRange = await detectOneWayDiffRange(projectRoot, branchName, baseBranch);

  let diffStr = '';
  try {
    const { stdout } = await exec('git', ['diff', '--raw', '--numstat', '-z', diffRange], {
      cwd: projectRoot,
      maxBuffer: MAX_BUFFER,
    });
    diffStr = stdout;
  } catch {
    return [];
  }

  const { statusMap, numstatMap, previousPathMap } = parseDiffRawNumstat(diffStr);

  return changedFilesFromMaps({ statusMap, numstatMap, previousPathMap, committed: true });
}

export async function getFileDiffFromBranch(
  projectRoot: string,
  branchName: string,
  filePath: string,
  baseBranch?: string,
): Promise<FileDiffResult> {
  const diffBase = await detectDiffBase(projectRoot, branchName, baseBranch);
  const base = diffBase.sha;
  const diffRange = oneWayDiffRange(diffBase, branchName);

  let diff = '';
  try {
    const { stdout } = await exec('git', ['diff', ...plainPatchArgs(), diffRange, '--', filePath], {
      cwd: projectRoot,
      maxBuffer: MAX_BUFFER,
    });
    diff = stdout;
  } catch {
    /* empty */
  }

  let oldContent = '';
  try {
    const { stdout } = await exec('git', ['show', `${base}:${filePath}`], {
      cwd: projectRoot,
      maxBuffer: MAX_BUFFER,
    });
    oldContent = stdout;
  } catch {
    /* file didn't exist at merge base */
  }

  let newContent = '';
  try {
    const { stdout } = await exec('git', ['show', `${branchName}:${filePath}`], {
      cwd: projectRoot,
      maxBuffer: MAX_BUFFER,
    });
    newContent = stdout;
  } catch {
    /* file doesn't exist on branch */
  }

  return { diff, oldContent, newContent };
}

/** Check whether a directory is the root of a git repository. */
export async function isGitRepo(dirPath: string): Promise<boolean> {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: dirPath });
    const toplevel = await fs.promises.realpath(stdout.trim());
    const resolved = await fs.promises.realpath(dirPath);
    return toplevel === resolved;
  } catch {
    return false;
  }
}

// --- Per-commit operations ---

export async function getBranchCommits(
  worktreePath: string,
  baseBranch?: string,
  recentFallback?: number,
): Promise<CommitInfo[]> {
  if (!fs.existsSync(worktreePath)) return [];
  const head = await pinHead(worktreePath);
  const mergeBase = await detectMergeBase(worktreePath, head, baseBranch);
  try {
    // A head still on its base has no commits of its own to list.
    const { stdout } =
      mergeBase === head
        ? { stdout: '' }
        : await exec(
            'git',
            ['log', `${mergeBase}..${head}`, '--pretty=format:%H%x00%s', '--reverse'],
            { cwd: worktreePath, maxBuffer: MAX_BUFFER },
          );
    if (!stdout.trim()) {
      // No branch-specific commits (e.g. direct mode on main). If a recent
      // fallback count was requested, list the last N commits from HEAD so
      // the user can still navigate commit history.
      if (recentFallback && recentFallback > 0) {
        return getRecentCommits(worktreePath, recentFallback);
      }
      return [];
    }
    return stdout
      .trim()
      .split('\n')
      .map((line) => {
        const sep = line.indexOf('\0');
        return {
          hash: sep >= 0 ? line.slice(0, sep) : line,
          message: sep >= 0 ? line.slice(sep + 1) : '',
        };
      });
  } catch (err) {
    logDebug('git', `getBranchCommits failed for ${worktreePath}: ${err}`);
    return [];
  }
}

/** Branch commits, oldest first, with their full messages — for squash commit defaults. */
export async function getBranchCommitMessages(
  worktreePath: string,
  baseBranch?: string,
): Promise<CommitInfo[]> {
  if (!fs.existsSync(worktreePath)) return [];
  const mergeBase = await detectMergeBase(worktreePath, 'HEAD', baseBranch);
  try {
    // Record separator between commits: bodies can contain newlines.
    const { stdout } = await exec(
      'git',
      ['log', `${mergeBase}..HEAD`, '--pretty=format:%H%x00%s%x00%b%x1e', '--reverse'],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    return stdout
      .split('\x1e')
      .map((record) => record.replace(/^\n/, ''))
      .filter((record) => record.trim())
      .map((record) => {
        const [hash = '', message = '', body = ''] = record.split('\0');
        return { hash, message, body: body.trim() };
      });
  } catch (err) {
    logDebug('git', `getBranchCommitMessages failed for ${worktreePath}: ${err}`);
    return [];
  }
}

async function getRecentCommits(worktreePath: string, count: number): Promise<CommitInfo[]> {
  try {
    const { stdout } = await exec(
      'git',
      ['log', `--max-count=${count}`, '--pretty=format:%H%x00%s', '--reverse'],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    if (!stdout.trim()) return [];
    return stdout
      .trim()
      .split('\n')
      .map((line) => {
        const sep = line.indexOf('\0');
        return {
          hash: sep >= 0 ? line.slice(0, sep) : line,
          message: sep >= 0 ? line.slice(sep + 1) : '',
        };
      });
  } catch (err) {
    logDebug('git', `getRecentCommits failed for ${worktreePath}: ${err}`);
    return [];
  }
}

export async function getCommitChangedFiles(
  worktreePath: string,
  commitHash: string,
): Promise<ChangedFile[]> {
  let diffStr = '';
  try {
    const { stdout } = await exec(
      'git',
      ['diff', '--raw', '--numstat', '-z', `${commitHash}^..${commitHash}`],
      { cwd: worktreePath, maxBuffer: MAX_BUFFER },
    );
    diffStr = stdout;
  } catch {
    // Likely the initial commit (no parent). Diff against the empty tree.
    try {
      const { stdout } = await exec(
        'git',
        ['diff', '--raw', '--numstat', '-z', `${EMPTY_TREE}..${commitHash}`],
        { cwd: worktreePath, maxBuffer: MAX_BUFFER },
      );
      diffStr = stdout;
    } catch (err) {
      logDebug('git', `getCommitChangedFiles failed for ${commitHash} in ${worktreePath}: ${err}`);
      return [];
    }
  }

  const { statusMap, numstatMap, previousPathMap } = parseDiffRawNumstat(diffStr);

  return changedFilesFromMaps({ statusMap, numstatMap, previousPathMap, committed: true });
}

export async function getCommitDiffs(worktreePath: string, commitHash: string): Promise<string> {
  try {
    const { stdout } = await exec(
      'git',
      ['diff', '-U3', ...plainPatchArgs(), `${commitHash}^..${commitHash}`],
      {
        cwd: worktreePath,
        maxBuffer: MAX_BUFFER,
      },
    );
    return stdout;
  } catch {
    // Likely the initial commit (no parent). Diff against the empty tree.
    try {
      const { stdout } = await exec(
        'git',
        ['diff', '-U3', ...plainPatchArgs(), `${EMPTY_TREE}..${commitHash}`],
        {
          cwd: worktreePath,
          maxBuffer: MAX_BUFFER,
        },
      );
      return stdout;
    } catch (err) {
      logDebug('git', `getCommitDiffs failed for ${commitHash} in ${worktreePath}: ${err}`);
      return '';
    }
  }
}
