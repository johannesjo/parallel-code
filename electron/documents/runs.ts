/**
 * Document workspaces: proposals from headless agents in isolated worktrees,
 * accepted into the canonical branch as one readable commit.
 *
 * Git holds the content; `.parallel/runs/` holds the run records. Proposals
 * change the canonical document only on acceptance; block edits are manual saves.
 */
import type { ChildProcess } from 'child_process';
import { spawnTask } from '../task-resources/controller.js';
import { isUtf8 } from 'buffer';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { BrowserWindow } from 'electron';
import { IPC } from '../ipc/channels.js';
import { errMessage } from '../log.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { buildPtySpawnEnv, validateCommand } from '../ipc/pty.js';
import { codexExecHasFlags } from '../ipc/codex-cli-flags.js';
import { loadEnvFile } from '../ipc/env-file.js';
import { sandboxedWorktreeOf } from '../ipc/sandboxed-worktrees.js';
import {
  createWorktree,
  ensureWorktreeContainerExclude,
  parseStatusV2,
  removeWorktree,
} from '../ipc/git.js';
import { parseWorktreeList } from '../ipc/git-worktree.js';
import { withCheckoutLock, withRepoLock } from '../ipc/repo-lock.js';
import { realpathOrResolve } from '../ipc/worktree-scripts.js';
import { trackOwnedProcess } from '../ipc/process-owners.js';
import { plainPatchArgs } from '../ipc/git-exec.js';
import { mergeTrees } from '../ipc/git-merge-tree.js';
import { git, gitCommit, gitOk, literalPathspec } from './git.js';
import { buildHeadlessLaunch, createHeadlessParser, dockerFolderLaunch } from './agents.js';
import { buildDocumentPrompt, parseDocumentRationale, type MergeCandidateInput } from './prompt.js';
import { appendCandidateLog, ensureDocumentLogsExclude } from './logs.js';
import { MAX_DOCUMENT_CANDIDATES, documentAgentSupport } from './shared.js';
import type {
  DocumentCandidateRecord,
  DocumentCandidateSpec,
  DocumentHistoryEntry,
  DocumentRunEvent,
  DocumentRunRecord,
  DocumentScope,
  DocumentSnapshot,
} from './types.js';

/** A proposal that runs longer than this is killed and marked failed. */
const CANDIDATE_TIMEOUT_MS = 30 * 60_000;
/** Longest instruction accepted from the renderer. */
const MAX_INSTRUCTION_CHARS = 20_000;
const RUNS_DIR = path.join('.parallel', 'runs');
/** Annotations ride along with content commits; kept in sync with document-annotations.ts. */
const ANNOTATIONS_FILE = path.posix.join('.parallel', 'annotations.json');
const MAIN_WORKTREE_DIR = path.join('.worktrees', 'parallel-doc-main');
const BRANCH_PREFIX = 'parallel-doc';
const WATCH_DEBOUNCE_MS = 200;
const WATCH_POLL_MS = 3_000;
const STDERR_TAIL_CHARS = 4_000;
const MAX_LOG_LINE_CHARS = 4_000;
/** Grace period between SIGTERM and SIGKILL when cancelling a candidate. */
const KILL_GRACE_MS = 5_000;
/** How long rejection waits for killed processes to settle before cleaning up. */
const SETTLE_WAIT_MS = 8_000;
/** Files the app seeds into a worktree; never the agent's doing. */
const SEEDED_PREFIXES = ['.claude/'];

// --- Validation -----------------------------------------------------------

/** A document path is repo-relative and stays inside the project's content. */
export function validateDocumentPath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('documentPath must be a string');
  const normalized = value.replace(/\\/g, '/').replace(/^\.\//, '');
  if (path.isAbsolute(normalized)) throw new Error('documentPath must be relative');
  if (normalized.split('/').some((seg) => seg === '..' || seg === ''))
    throw new Error('documentPath must not contain ".." or empty segments');
  if (/^\.(parallel|worktrees|git)(\/|$)/.test(normalized))
    throw new Error('documentPath must not point into .parallel, .worktrees or .git');
  return normalized;
}

function validateRunId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9-]{4,64}$/i.test(value))
    throw new Error('runId is invalid');
  return value;
}

function validateCandidateId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(value))
    throw new Error('candidateId is invalid');
  return value;
}

export function validateSha(value: unknown, label = 'sha'): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{7,64}$/i.test(value))
    throw new Error(`${label} must be a commit hash`);
  return value;
}

const BRANCH_RE = /^parallel-doc\/[a-z0-9][a-z0-9-]{0,80}$/;

function validateScope(value: unknown, documentPath: string): DocumentScope {
  if (!value || typeof value !== 'object') throw new Error('scope must be an object');
  const s = value as Record<string, unknown>;
  const wholeDocument = s.wholeDocument === true;
  const startLine = Number(s.startLine);
  const endLine = Number(s.endLine);
  if (!wholeDocument) {
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1)
      throw new Error('scope lines must be positive integers');
    if (endLine < startLine) throw new Error('scope endLine must not precede startLine');
  }
  const quote = typeof s.quote === 'string' ? s.quote : '';
  const heading = typeof s.heading === 'string' && s.heading.trim() ? s.heading.trim() : undefined;
  return {
    path: documentPath,
    wholeDocument,
    startLine: wholeDocument ? 1 : startLine,
    endLine: wholeDocument ? 1 : endLine,
    quote: quote.slice(0, 20_000),
    heading,
  };
}

function validateCandidateSpecs(value: unknown): DocumentCandidateSpec[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('candidates must be a list');
  if (value.length > MAX_DOCUMENT_CANDIDATES)
    throw new Error(`At most ${MAX_DOCUMENT_CANDIDATES} candidates per run`);
  const seen = new Set<string>();
  return value.map((raw): DocumentCandidateSpec => {
    if (!raw || typeof raw !== 'object') throw new Error('candidate must be an object');
    const c = raw as Record<string, unknown>;
    const id = validateCandidateId(c.id);
    if (seen.has(id)) throw new Error('duplicate candidate id');
    seen.add(id);
    const str = (key: string): string => {
      const v = c[key];
      if (typeof v !== 'string' || !v.trim()) throw new Error(`candidate.${key} must be a string`);
      return v;
    };
    const optStr = (key: string): string | undefined => {
      const v = c[key];
      if (v === undefined || v === null || v === '') return undefined;
      if (typeof v !== 'string') throw new Error(`candidate.${key} must be a string`);
      return v;
    };
    const label = str('label');
    if (!/^[A-Za-z0-9 _-]{1,24}$/.test(label)) throw new Error('candidate.label is invalid');
    const agentId = str('agentId');
    if (!documentAgentSupport(agentId).headless)
      throw new Error(`Agent "${agentId}" has no headless mode for document runs.`);
    const command = str('command');
    if (/[\s;&|<>$`'"\\]/.test(command)) throw new Error('candidate.command is invalid');
    // Session ids and shas are handed to CLIs and git as positional values;
    // a leading dash would turn them into flags.
    const sessionId = optStr('sessionId');
    if (sessionId && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(sessionId))
      throw new Error('candidate.sessionId is invalid');
    // Model names go straight to the CLI as a flag value: a leading dash
    // would make a flag of it.
    const model = optStr('model');
    if (model && !/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,63}$/.test(model))
      throw new Error('candidate.model is invalid');
    const effort = optStr('effort');
    if (effort && !documentAgentSupport(agentId).efforts.includes(effort))
      throw new Error(`candidate.effort "${effort}" is not a level ${agentId} accepts`);
    const sessionLastShaRaw = optStr('sessionLastSha');
    const sessionLastSha =
      sessionLastShaRaw === undefined
        ? undefined
        : validateSha(sessionLastShaRaw, 'candidate.sessionLastSha');
    return {
      id,
      label,
      agentId,
      agentName: str('agentName').slice(0, 64),
      command,
      isMain: c.isMain === true,
      model,
      effort,
      sessionId,
      sessionLastSha,
      envFile: optStr('envFile'),
    };
  });
}

/** True when `candidate` (typically a persisted path) resolves under `dir`. */
function isInside(dir: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(candidate));
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// --- Snapshots and watcher ------------------------------------------------

async function headSha(projectRoot: string): Promise<string | null> {
  try {
    return (await git(projectRoot, ['rev-parse', '--verify', 'HEAD'])).trim() || null;
  } catch {
    return null;
  }
}

async function currentBranch(projectRoot: string): Promise<string | null> {
  try {
    const out = (await git(projectRoot, ['symbolic-ref', '--short', '-q', 'HEAD'])).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Pathspec for "pending edits": tracked content only, never run records. */
const CONTENT_PATHSPEC = ['--', '.', ':(exclude).parallel'];

/**
 * Where a document really lives inside the project. A clone can track a
 * symlink pointing anywhere its owner can read, and the file's contents go on
 * into prompts and annotations, so neither reading nor writing follows one.
 */
function documentFilePath(projectRoot: string, documentPath: string): string {
  const target = path.join(fs.realpathSync(projectRoot), documentPath);
  if (fs.realpathSync(target) !== target || !fs.lstatSync(target).isFile())
    throw new Error('Cannot use a document reached through a symbolic link.');
  return target;
}

export async function readDocumentSnapshot(
  projectRoot: string,
  documentPath: string,
): Promise<DocumentSnapshot> {
  let content = '';
  let missing = false;
  try {
    content = await fs.promises.readFile(documentFilePath(projectRoot, documentPath), 'utf-8');
  } catch {
    missing = true;
  }
  // One status call answers HEAD, branch and dirty: the watcher polls this
  // every few seconds, so three git spawns per tick add up.
  let state = { headSha: null as string | null, branch: null as string | null, dirty: false };
  try {
    const out = await git(projectRoot, [
      '--no-optional-locks',
      'status',
      '--porcelain=v2',
      '--branch',
      '--no-ahead-behind',
      // Untracked files are deliberately not "pending edits": sweeping them
      // into a commit would put scratch files into the canonical history.
      '--untracked-files=no',
      ...CONTENT_PATHSPEC,
    ]);
    const parsed = parseStatusV2(out);
    state = {
      headSha: parsed.headSha,
      branch: parsed.currentBranch,
      dirty: parsed.hasUncommittedChanges,
    };
  } catch {
    // Not a repository (or it vanished): report no git state, as before.
  }
  return { content, ...state, missing };
}

/**
 * Reads a document the app is about to rewrite. Other encodings decode lossily,
 * so writing the text back would garble every character outside ASCII.
 */
function readRewritableText(file: string): string {
  const bytes = fs.readFileSync(file);
  if (!isUtf8(bytes))
    throw new Error(
      'This document is not saved as UTF-8 text, and changing it here would garble its special characters. Convert it to UTF-8 first.',
    );
  return bytes.toString('utf8');
}

/** Manual block edits wait for whatever else changes this checkout, such as acceptance or a merge. */
export async function writeDocumentBlock(
  projectRoot: string,
  args: Record<string, unknown>,
): Promise<void> {
  const documentPath = validateDocumentPath(args.documentPath);
  const { expectedContent, startOffset, endOffset, replacement } = args;
  if (typeof expectedContent !== 'string' || typeof replacement !== 'string')
    throw new Error('Document content and replacement must be strings.');
  if (expectedContent.length > 5_000_000 || replacement.length > 5_000_000)
    throw new Error('The document is too large for block editing.');
  if (
    typeof startOffset !== 'number' ||
    typeof endOffset !== 'number' ||
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    endOffset < startOffset ||
    endOffset > expectedContent.length
  )
    throw new Error('Invalid block range.');
  return withCheckoutLock(projectRoot, async () => {
    const target = documentFilePath(projectRoot, documentPath);
    if (readRewritableText(target) !== expectedContent)
      throw new Error(
        'The document changed while you were editing. Copy your edit, then reopen the block.',
      );
    atomicWriteFileSync(
      target,
      expectedContent.slice(0, startOffset) + replacement + expectedContent.slice(endOffset),
    );
  });
}

interface DocumentWatcher {
  projectRoot: string;
  fsWatcher: fs.FSWatcher | null;
  debounce: ReturnType<typeof setTimeout> | null;
  poll: ReturnType<typeof setInterval>;
  lastKey: string;
}

const watchers = new Map<string, DocumentWatcher>();

function snapshotKey(s: DocumentSnapshot): string {
  return `${s.headSha ?? ''}|${s.branch ?? ''}|${s.dirty}|${s.missing}|${s.content.length}|${s.content}`;
}

export function startDocumentWatcher(
  win: BrowserWindow,
  key: string,
  projectRoot: string,
  documentPath: string,
): void {
  stopDocumentWatcher(key);
  const docDir = path.dirname(path.join(projectRoot, documentPath));
  const docName = path.basename(documentPath);

  const emit = async () => {
    const current = watchers.get(key);
    if (!current || win.isDestroyed()) return;
    const snapshot = await readDocumentSnapshot(projectRoot, documentPath).catch(() => null);
    if (!snapshot) return;
    const k = snapshotKey(snapshot);
    if (k === current.lastKey) return;
    current.lastKey = k;
    win.webContents.send(IPC.DocumentChanged, { key, snapshot });
  };

  const schedule = () => {
    const current = watchers.get(key);
    if (!current) return;
    if (current.debounce) clearTimeout(current.debounce);
    current.debounce = setTimeout(() => {
      current.debounce = null;
      void emit();
    }, WATCH_DEBOUNCE_MS);
  };

  let fsWatcher: fs.FSWatcher | null = null;
  try {
    fsWatcher = fs.watch(docDir, (_event, fileName) => {
      if (fileName && fileName !== docName) return;
      schedule();
    });
    fsWatcher.on('error', (err) => console.warn(`[documents] watcher error for ${docDir}:`, err));
  } catch (err) {
    console.warn(`[documents] cannot watch ${docDir}:`, err);
  }

  watchers.set(key, {
    projectRoot,
    fsWatcher,
    debounce: null,
    // HEAD and dirty state change without touching the document (commits in
    // a terminal, edits to other files), so poll those on a slow cadence.
    // Nobody sees a hidden window; the first tick after it reappears catches up.
    poll: setInterval(() => {
      if (!win.isDestroyed() && win.isVisible() && !win.isMinimized()) void emit();
    }, WATCH_POLL_MS),
    lastKey: '',
  });
}

export function stopDocumentWatcher(key: string): void {
  const entry = watchers.get(key);
  if (!entry) return;
  if (entry.debounce) clearTimeout(entry.debounce);
  clearInterval(entry.poll);
  entry.fsWatcher?.close();
  watchers.delete(key);
}

/** Whether a view shows a document of this project; each view keeps a watcher while it does. */
export function isDocumentWatched(projectRoot: string): boolean {
  return [...watchers.values()].some((entry) => entry.projectRoot === projectRoot);
}

export function stopAllDocumentWatchers(): void {
  for (const key of [...watchers.keys()]) stopDocumentWatcher(key);
}

// --- Run records ----------------------------------------------------------

function runsDir(projectRoot: string): string {
  return path.join(projectRoot, RUNS_DIR);
}

function runRecordRelPath(runId: string): string {
  return path.posix.join('.parallel', 'runs', `${runId}.json`);
}

function runRecordPath(projectRoot: string, runId: string): string {
  return path.join(runsDir(projectRoot), `${runId}.json`);
}

function writeRunRecord(projectRoot: string, run: DocumentRunRecord): void {
  fs.mkdirSync(runsDir(projectRoot), { recursive: true });
  atomicWriteFileSync(runRecordPath(projectRoot, run.id), JSON.stringify(run, null, 2) + '\n');
}

/**
 * Run records travel with the repository, so a clone can carry records
 * written by someone else. Anything that is later handed to git or the
 * filesystem is checked against what this app would have produced; a record
 * that fails is treated as absent.
 */
export function sanitizeRunRecord(projectRoot: string, raw: unknown): DocumentRunRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = raw as DocumentRunRecord;
  if (run.version !== 1 || !Array.isArray(run.candidates)) return null;
  try {
    validateRunId(run.id);
    validateDocumentPath(run.documentPath);
    validateSha(run.baseSha, 'baseSha');
    if (run.refinement) {
      validateRunId(run.refinement.runId);
      validateCandidateId(run.refinement.candidateId);
    }
    if (run.merge) validateMerge(run.merge);
  } catch {
    return null;
  }
  const worktreesDir = path.join(projectRoot, '.worktrees');
  for (const c of run.candidates) {
    if (!c || typeof c !== 'object') return null;
    try {
      validateCandidateId(c.id);
      if (c.commitSha !== null && c.commitSha !== undefined) validateSha(c.commitSha, 'commitSha');
    } catch {
      return null;
    }
    if (typeof c.branch !== 'string' || !BRANCH_RE.test(c.branch)) return null;
    if (typeof c.worktreePath !== 'string' || !isInside(worktreesDir, c.worktreePath)) return null;
  }
  return run;
}

function readRunRecord(projectRoot: string, runId: string): DocumentRunRecord | null {
  try {
    const raw = fs.readFileSync(runRecordPath(projectRoot, runId), 'utf-8');
    return sanitizeRunRecord(projectRoot, JSON.parse(raw));
  } catch {
    return null;
  }
}

function requireRunRecord(projectRoot: string, runId: string): DocumentRunRecord {
  const run = readRunRecord(projectRoot, runId);
  if (!run) throw new Error(`Run ${runId} not found`);
  return run;
}

// --- Active runs ----------------------------------------------------------

interface ActiveCandidate {
  proc: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  killTimer: ReturnType<typeof setTimeout> | null;
  cancelled: boolean;
  /** Resolves once the process has exited and its record was written. */
  settled: Promise<void>;
  resolveSettled: () => void;
  /** Record of the candidate this process works for. */
  candidate: DocumentCandidateRecord;
}

interface ActiveRun {
  projectRoot: string;
  candidates: Map<string, ActiveCandidate>;
  /** Dispatch is still handing candidates out, so an empty map is not the end. */
  spawning: boolean;
}

const activeRuns = new Map<string, ActiveRun>();

function sendEvent(win: BrowserWindow, event: DocumentRunEvent): void {
  if (!win.isDestroyed()) win.webContents.send(IPC.DocumentRunEvent, event);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Whether an active run in this project still has its main candidate working. */
function mainSessionBusy(projectRoot: string): boolean {
  const root = path.resolve(projectRoot);
  for (const run of activeRuns.values()) {
    if (path.resolve(run.projectRoot) !== root) continue;
    for (const entry of run.candidates.values()) {
      if (entry.candidate.isMain) return true;
    }
  }
  return false;
}

/** Kills a candidate's whole process group, escalating to SIGKILL after a grace period. */
function killCandidate(entry: ActiveCandidate): void {
  const pid = entry.proc.pid;
  if (!pid || entry.proc.exitCode !== null || entry.proc.signalCode !== null) return;
  const signal = (sig: NodeJS.Signals) => {
    try {
      // Negative pid: the process group created by `detached: true`.
      process.kill(-pid, sig);
    } catch {
      try {
        entry.proc.kill(sig);
      } catch {
        // Already gone.
      }
    }
  };
  signal('SIGTERM');
  if (!entry.killTimer) {
    entry.killTimer = setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS);
    entry.killTimer.unref?.();
  }
}

/** Runs the app persisted as running but that no process backs any more. */
function reconcileInterrupted(projectRoot: string, run: DocumentRunRecord): DocumentRunRecord {
  if (run.status !== 'running' || activeRuns.has(run.id)) return run;
  for (const c of run.candidates) {
    if (c.status === 'running') {
      c.status = 'interrupted';
      c.finishedAt = nowIso();
      c.error = 'The app was closed while this proposal was running.';
    }
  }
  run.status = 'finished';
  run.finishedAt = run.finishedAt ?? nowIso();
  writeRunRecord(projectRoot, run);
  return run;
}

export function listDocumentRuns(projectRoot: string): DocumentRunRecord[] {
  let names: string[];
  try {
    names = fs.readdirSync(runsDir(projectRoot)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const runs: DocumentRunRecord[] = [];
  for (const name of names) {
    const run = readRunRecord(projectRoot, name.slice(0, -'.json'.length));
    if (run) runs.push(reconcileInterrupted(projectRoot, run));
  }
  runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return runs;
}

/** The run whose candidate owns `branch`, if any record says so. */
function runOwningBranch(projectRoot: string, branch: string): DocumentRunRecord | undefined {
  return listDocumentRuns(projectRoot).find((r) => r.candidates.some((c) => c.branch === branch));
}

// --- Pending manual edits -------------------------------------------------

/**
 * Tracked content that differs from HEAD: what the user has been editing.
 * `--diff-filter=MDT` leaves out additions, so a new file the user staged by
 * hand is not swept into a commit this app writes.
 */
async function pendingContentPaths(projectRoot: string): Promise<string[]> {
  const out = await git(projectRoot, [
    'diff',
    '--name-only',
    '-z',
    '--diff-filter=MDT',
    'HEAD',
    ...CONTENT_PATHSPEC,
  ]).catch(() => '');
  return out.split('\0').filter(Boolean);
}

/**
 * Commits the user's edits to tracked files as a plain commit, so the run
 * has a real base. Returns HEAD afterwards. Throws in an empty repository.
 */
export async function commitPendingEdits(projectRoot: string): Promise<string> {
  ensureWorktreeContainerExclude(projectRoot);
  const paths = await pendingContentPaths(projectRoot);
  await git(projectRoot, ['add', '-u', ...CONTENT_PATHSPEC]);
  if (await stageAnnotations(projectRoot)) paths.push(ANNOTATIONS_FILE);
  if (paths.length > 0) await commitPaths(projectRoot, 'Manual edits', paths);
  const sha = await headSha(projectRoot);
  if (!sha) throw new Error('The project repository has no commits yet.');
  return sha;
}

/**
 * Commits exactly `paths`. `--only` takes them from the working tree and
 * leaves the rest of the index alone, so whatever the user had staged stays
 * staged instead of riding along in a commit this app attributes to itself.
 */
async function commitPaths(projectRoot: string, message: string, paths: string[]): Promise<void> {
  const pathspecs = paths.map(literalPathspec);
  await gitCommit(projectRoot, ['-q', '--only', '-m', message, '--', ...pathspecs]);
}

/**
 * Puts `paths` back as `tree` has them, in the index and on disk, and touches
 * nothing else: `reset --hard` would also delete a new file the user staged by
 * hand (kept out of the app's commits on purpose) and wipe edits made meanwhile
 * to other files. A path the tree lacks is removed, so callers pass only paths
 * the failed step wrote; git never writes over an untracked file to get there.
 */
async function restorePaths(
  projectRoot: string,
  tree: string,
  paths: readonly string[],
): Promise<void> {
  for (const p of paths) {
    const ok = (await gitOk(projectRoot, ['cat-file', '-e', `${tree}:${p}`]))
      ? await gitOk(projectRoot, ['checkout', '-q', tree, '--', literalPathspec(p)])
      : await gitOk(projectRoot, ['rm', '-q', '-f', '--ignore-unmatch', '--', literalPathspec(p)]);
    if (!ok) console.warn('[documents] could not restore after a failed integration:', p);
  }
}

/** The `paths` whose index entry differs from `tree`, merge conflicts included. */
async function changedSince(
  projectRoot: string,
  tree: string,
  paths: readonly string[],
): Promise<string[]> {
  const changed: string[] = [];
  for (const p of paths) {
    if (
      !(await gitOk(projectRoot, ['diff', '--cached', '--quiet', tree, '--', literalPathspec(p)]))
    )
      changed.push(p);
  }
  return changed;
}

/** Unstages `paths` and leaves their files as they are. */
async function unstage(projectRoot: string, paths: readonly string[]): Promise<void> {
  for (const p of paths) {
    if (!(await gitOk(projectRoot, ['reset', '-q', '--', literalPathspec(p)])))
      console.warn('[documents] could not unstage after a failed integration:', p);
  }
}

/**
 * Annotations are committed alongside content and metadata, never on their
 * own. Returns true when the file exists and differs from HEAD.
 */
async function stageAnnotations(projectRoot: string): Promise<boolean> {
  if (!fs.existsSync(path.join(projectRoot, ANNOTATIONS_FILE))) return false;
  if (!(await gitOk(projectRoot, ['add', '-f', '--', ANNOTATIONS_FILE]))) return false;
  return !(await gitOk(projectRoot, ['diff', '--cached', '--quiet', '--', ANNOTATIONS_FILE]));
}

// --- Worktrees ------------------------------------------------------------

function shortRunId(runId: string): string {
  return runId.replace(/-/g, '').slice(0, 8);
}

function candidateBranch(runId: string, label: string): string {
  return `${BRANCH_PREFIX}/${shortRunId(runId)}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

/** The main session keeps one worktree so its working directory never changes. */
async function prepareMainWorktree(
  projectRoot: string,
  branch: string,
  baseSha: string,
): Promise<string> {
  const worktreePath = path.join(projectRoot, MAIN_WORKTREE_DIR);
  ensureWorktreeContainerExclude(projectRoot);
  await gitOk(projectRoot, ['worktree', 'prune']);
  if (!fs.existsSync(path.join(worktreePath, '.git'))) {
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    await git(projectRoot, ['worktree', 'add', '-b', branch, worktreePath, baseSha]);
    return worktreePath;
  }
  if (!(await isDocumentWorktree(projectRoot, worktreePath))) {
    throw new Error(
      `${MAIN_WORKTREE_DIR} is not this repository's document worktree. Remove it and try again.`,
    );
  }
  const previous = await currentBranch(worktreePath);
  await git(worktreePath, ['reset', '--hard', '-q']);
  await git(worktreePath, ['clean', '-fdq']);
  await git(worktreePath, ['checkout', '-q', '-B', branch, baseSha]);
  // The branch the worktree just left belongs to an earlier run. Drop it
  // once that run is settled; a proposal still under review keeps its branch.
  if (previous && previous !== branch && BRANCH_RE.test(previous)) {
    const owner = runOwningBranch(projectRoot, previous);
    if (!owner || owner.status === 'accepted' || owner.status === 'rejected') {
      await gitOk(projectRoot, ['branch', '-D', previous]);
    }
  }
  return worktreePath;
}

/**
 * Whether Git records `worktreePath` as one of this repository's linked
 * worktrees, and the document one. The reset and clean that reuse it discard
 * work, and a link committed in its place could aim them at the main checkout,
 * a task's worktree or another repository.
 */
async function isDocumentWorktree(projectRoot: string, worktreePath: string): Promise<boolean> {
  // Git for Windows prints the long, correctly cased path, whatever the project's.
  const real = realpathOrResolve(worktreePath);
  const listed = parseWorktreeList(await git(projectRoot, ['worktree', 'list', '--porcelain']));
  // The first entry is the main checkout.
  const entry = listed.slice(1).find((item) => realpathOrResolve(item.path) === real);
  if (!entry) return false;
  const throughLink = [path.dirname(worktreePath), worktreePath].some((p) => {
    try {
      return fs.lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  });
  // A `.worktrees` the user moved to another disk is fine, but only for a worktree
  // on a document branch: anything else reached through a link is someone else's.
  return !throughLink || (entry.branchName !== null && BRANCH_RE.test(entry.branchName));
}

async function prepareAlternateWorktree(
  projectRoot: string,
  branch: string,
  baseSha: string,
): Promise<string> {
  const { path: worktreePath } = await createWorktree(
    projectRoot,
    branch,
    [],
    baseSha,
    true,
    [],
    true,
  );
  return worktreePath;
}

async function cleanupCandidate(
  projectRoot: string,
  candidate: DocumentCandidateRecord,
): Promise<void> {
  // Records are sanitized on load, but this is the destructive step: check again.
  if (!BRANCH_RE.test(candidate.branch)) return;
  if (!isInside(path.join(projectRoot, '.worktrees'), candidate.worktreePath)) return;
  if (candidate.isMain) {
    // The persistent worktree stays; only drop the branch when it is no
    // longer checked out there (the next dispatch moves it and deletes it).
    const mainPath = path.join(projectRoot, MAIN_WORKTREE_DIR);
    const checkedOut = await currentBranch(mainPath).catch(() => null);
    if (checkedOut !== candidate.branch)
      await gitOk(projectRoot, ['branch', '-D', candidate.branch]);
    return;
  }
  await removeWorktree(projectRoot, candidate.branch, true, candidate.worktreePath).catch((err) =>
    console.warn(`[documents] cleanup of ${candidate.branch} failed:`, err),
  );
}

// --- Scope enforcement ----------------------------------------------------

/**
 * Counts hunks of a `-U0` diff whose old-file range reaches outside the scope,
 * wholly or by running on past one of its edges.
 */
export function countOutOfScopeHunks(diffU0: string, scope: DocumentScope): number {
  if (scope.wholeDocument) return 0;
  let count = 0;
  const re = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm;
  let m: RegExpExecArray | null;
  // One line of slack on either side: agents routinely re-wrap the
  // neighbouring blank line or paragraph boundary.
  const first = scope.startLine - 1;
  const last = scope.endLine + 1;
  while ((m = re.exec(diffU0)) !== null) {
    const start = Number(m[1]);
    const len = m[2] === undefined ? 1 : Number(m[2]);
    // A pure insertion reports the line *before* it with length 0; it lands
    // in scope when it touches that line or the next.
    const inScope =
      len === 0 ? start + 1 >= first && start <= last : start >= first && start + len - 1 <= last;
    if (!inScope) count++;
  }
  return count;
}

// --- Dispatch -------------------------------------------------------------

export interface DispatchDocumentRunArgs {
  projectRoot: string;
  documentPath: unknown;
  instruction: unknown;
  scope: unknown;
  candidates: unknown;
  refinement?: unknown;
  merge?: unknown;
}

/** `{ runId, candidateIds }` as sent by the renderer: two or more proposals of one run. */
function validateMerge(value: unknown): NonNullable<DocumentRunRecord['merge']> {
  if (!value || typeof value !== 'object') throw new Error('merge must name the proposals');
  const source = value as Record<string, unknown>;
  const ids = source.candidateIds;
  if (!Array.isArray(ids) || ids.length < 2) throw new Error('merge needs at least two proposals');
  if (ids.length > MAX_DOCUMENT_CANDIDATES) throw new Error('merge names too many proposals');
  const candidateIds = ids.map(validateCandidateId);
  if (new Set(candidateIds).size !== candidateIds.length)
    throw new Error('merge names a proposal twice');
  return { runId: validateRunId(source.runId), candidateIds };
}

/** The proposals of `sourceRun` a merge folds together, each as a diff against the base. */
async function mergeInputs(
  projectRoot: string,
  sourceRun: DocumentRunRecord,
  candidateIds: readonly string[],
): Promise<MergeCandidateInput[]> {
  const inputs: MergeCandidateInput[] = [];
  for (const id of candidateIds) {
    const candidate = sourceRun.candidates.find((c) => c.id === id);
    if (candidate?.status !== 'done' || !candidate.commitSha)
      throw new Error(`Candidate ${id} has no completed proposal to merge.`);
    const diff = await git(projectRoot, [
      'diff',
      ...plainPatchArgs(),
      `${sourceRun.baseSha}..${candidate.commitSha}`,
      '--',
      literalPathspec(sourceRun.documentPath),
    ]);
    inputs.push({
      label: candidate.label,
      agentName: candidate.agentName,
      diff,
      summary: candidate.rationale?.summary,
      note: candidate.note,
    });
  }
  return inputs;
}

function parseChangedPaths(porcelainZ: string): string[] {
  const out: string[] = [];
  for (const entry of porcelainZ.split('\0')) {
    if (!entry.trim()) continue;
    // "XY path". Renames would add a second, status-less NUL entry that this
    // would mangle — callers reset the index first, so status never reports
    // one here.
    const p = entry.slice(3);
    if (p) out.push(p);
  }
  return out;
}

function trailerBlock(entries: [string, string][]): string {
  return entries
    .filter(([, v]) => v.trim().length > 0)
    .map(([k, v]) => `Parallel-${k}: ${v.replace(/\s+/g, ' ').trim()}`)
    .join('\n');
}

function scopeTrailer(scope: DocumentScope): string {
  if (scope.wholeDocument) return scope.path;
  return `${scope.path}#L${scope.startLine}-L${scope.endLine}`;
}

function commitTitle(summary: string, fallback: string): string {
  const line = (summary || fallback).split('\n')[0].trim();
  return line.length > 72 ? line.slice(0, 69).trimEnd() + '…' : line;
}

/** Agent-written text that lands in a commit body: one line, no trailer look-alikes. */
function bodyLine(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^Parallel-/i, 'Parallel ')
    .trim();
}

/**
 * Turns whatever the agent left in its worktree into a proposal commit that
 * contains only the document, and records what was stripped.
 */
async function finalizeCandidate(
  run: DocumentRunRecord,
  candidate: DocumentCandidateRecord,
  outcome: { resultText: string; sessionId?: string; error?: string },
  exitCode: number | null,
  stderrTail: string,
  cancelled: boolean,
): Promise<void> {
  const { worktreePath } = candidate;
  candidate.exitCode = exitCode;
  candidate.finishedAt = nowIso();
  if (outcome.sessionId) candidate.sessionId = outcome.sessionId;
  candidate.resultText = outcome.resultText.slice(0, 50_000);

  if (cancelled) {
    candidate.status = 'cancelled';
    candidate.error = 'Cancelled.';
    return;
  }

  try {
    // The worktree must still be on this candidate's branch; otherwise the
    // commit would land on someone else's proposal.
    const onBranch = await currentBranch(worktreePath);
    if (onBranch !== candidate.branch) {
      throw new Error(
        `The worktree moved to '${onBranch ?? 'a detached HEAD'}' while the agent was working.`,
      );
    }

    // An agent with a shell may have staged files; scope is judged against
    // HEAD, not the index, so unstage everything first.
    await git(worktreePath, ['reset', '-q']);
    const docPath = run.documentPath;
    const docPathspec = literalPathspec(docPath);
    const changed = parseChangedPaths(
      await git(worktreePath, ['status', '--porcelain', '-z', '--untracked-files=all']),
    );
    const outOfScope = changed.filter(
      (p) => p !== docPath && !SEEDED_PREFIXES.some((prefix) => p.startsWith(prefix)),
    );
    if (changed.some((p) => p !== docPath)) {
      // Keep the document edit, drop everything else.
      const docAbs = path.join(worktreePath, docPath);
      const keep = fs.existsSync(docAbs) ? fs.readFileSync(docAbs) : null;
      await git(worktreePath, ['checkout', '-q', '--', '.']);
      await git(worktreePath, ['clean', '-fdq']);
      if (keep !== null) fs.writeFileSync(docAbs, keep);
    }
    if (outOfScope.length > 0) candidate.outOfScopeFiles = outOfScope.slice(0, 50);

    const docChanged = !(await gitOk(worktreePath, ['diff', '--quiet', 'HEAD', '--', docPathspec]));
    const rationale = parseDocumentRationale(outcome.resultText);
    candidate.rationale = rationale;

    if (!docChanged) {
      candidate.noChanges = true;
      candidate.commitSha = null;
      candidate.status = outcome.error || (exitCode !== 0 && exitCode !== null) ? 'failed' : 'done';
      candidate.error = outcome.error ?? (candidate.status === 'failed' ? stderrTail : undefined);
      return;
    }

    const diffU0 = await git(worktreePath, [
      'diff',
      '-U0',
      ...plainPatchArgs(),
      'HEAD',
      '--',
      docPathspec,
    ]);
    const strayHunks = countOutOfScopeHunks(diffU0, run.scope);
    if (strayHunks > 0) candidate.outOfScopeHunks = strayHunks;

    const body = [
      commitTitle(bodyLine(rationale.summary), `Proposal from ${candidate.agentName}`),
      '',
      ...rationale.changes.map((c) => `- ${bodyLine(c)}`),
      '',
      trailerBlock([
        ['Run', run.id],
        ['Agent', candidate.agentName],
        ...modelTrailers(candidate),
        ['Candidate', candidate.label],
        ['Scope', scopeTrailer(run.scope)],
        ['Base', run.baseSha],
      ]),
    ].join('\n');
    await git(worktreePath, ['add', '--', docPathspec]);
    await gitCommit(worktreePath, ['-q', '--only', '-m', body, '--', docPathspec]);
    // -z, or git quotes a name with accents and it never equals docPath.
    const committed = (await git(worktreePath, ['show', '--format=', '--name-only', '-z', 'HEAD']))
      .split('\0')
      .filter(Boolean);
    if (committed.length !== 1 || committed[0] !== docPath) {
      throw new Error(`Proposal commit touched ${committed.join(', ')} instead of ${docPath}.`);
    }
    candidate.commitSha = (await git(worktreePath, ['rev-parse', 'HEAD'])).trim();
    // Kept for review even when the agent stopped early, as a timed-out edit
    // is; the error says so, rather than passing the edit off as finished.
    candidate.status = 'done';
    if (outcome.error) candidate.error = outcome.error;
    else if (exitCode !== 0 && exitCode !== null)
      candidate.error = `The agent exited with code ${exitCode} before it finished, so this proposal may be incomplete.`;
  } catch (err) {
    candidate.status = 'failed';
    candidate.error = errMessage(err);
    candidate.commitSha = null;
  }
}

/**
 * Persists a finished candidate under the checkout's lock, re-reading the
 * record so a note or a rejection written meanwhile survives. Returns the
 * record as stored. The candidate counts as active until then: a merge may hold
 * the lock for minutes, and a run without active candidates reads as one the
 * app was closed on.
 */
async function storeCandidateResult(
  projectRoot: string,
  runId: string,
  candidate: DocumentCandidateRecord,
  active: ActiveRun,
): Promise<DocumentRunRecord | null> {
  return withCheckoutLock(projectRoot, async () => {
    active.candidates.delete(candidate.id);
    const allSettled = active.candidates.size === 0 && !active.spawning;
    if (allSettled) activeRuns.delete(runId);
    const fresh = readRunRecord(projectRoot, runId);
    if (!fresh) return null;
    const idx = fresh.candidates.findIndex((c) => c.id === candidate.id);
    const stored = idx >= 0 ? fresh.candidates[idx] : undefined;
    const merged: DocumentCandidateRecord = { ...candidate, note: stored?.note ?? candidate.note };
    // A rejection that landed first wins over the process's own verdict.
    if (stored?.status === 'cancelled' && fresh.status === 'rejected') merged.status = 'cancelled';
    if (idx >= 0) fresh.candidates[idx] = merged;
    else fresh.candidates.push(merged);
    if (allSettled && fresh.status === 'running') {
      fresh.status = 'finished';
      fresh.finishedAt = nowIso();
    }
    writeRunRecord(projectRoot, fresh);
    return fresh;
  });
}

function spawnCandidate(
  win: BrowserWindow,
  projectRoot: string,
  run: DocumentRunRecord,
  spec: DocumentCandidateSpec,
  candidate: DocumentCandidateRecord,
  prompt: string,
  codexHasFlags: boolean,
): void {
  const active = activeRuns.get(run.id);
  if (!active) return;

  const fileEnv = spec.envFile?.trim() ? loadEnvFile(spec.envFile) : {};
  const { dockerFolder, env } = dockerFolderLaunch(projectRoot, buildPtySpawnEnv({}, fileEnv));
  const launch = buildHeadlessLaunch({
    agentId: spec.agentId,
    command: spec.command,
    prompt,
    sessionId: spec.sessionId,
    newSessionId: randomUUID(),
    model: spec.model,
    effort: spec.effort,
    codexHasFlags,
    dockerFolder,
  });
  const parser = createHeadlessParser(spec.agentId);

  const proc = trackOwnedProcess(
    spawnTask(launch.command, launch.args, {
      cwd: candidate.worktreePath,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group, so cancelling reaches the CLI's children too.
      detached: true,
      taskGroup: run.id,
    }),
    { kind: 'document-run', runId: run.id, documentPath: run.documentPath },
  );
  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');

  let resolveSettled: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const entry: ActiveCandidate = {
    proc,
    cancelled: false,
    killTimer: null,
    settled,
    resolveSettled,
    candidate,
    timer: setTimeout(() => {
      candidate.error = 'Timed out.';
      killCandidate(entry);
    }, CANDIDATE_TIMEOUT_MS),
  };
  active.candidates.set(candidate.id, entry);

  let stderrTail = '';
  const log = (text: string) => {
    const clipped =
      text.length > MAX_LOG_LINE_CHARS ? text.slice(0, MAX_LOG_LINE_CHARS) + '…' : text;
    // The rail shows a bounded tail; the file keeps everything for later reading.
    appendCandidateLog(projectRoot, run.id, candidate.id, clipped);
    sendEvent(win, {
      type: 'log',
      projectRoot,
      runId: run.id,
      candidateId: candidate.id,
      text: clipped,
    });
  };

  proc.stdout?.on('data', (chunk: string) => {
    for (const line of parser.feed(chunk)) log(line);
  });
  proc.stderr?.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    if (chunk.trim()) log(chunk.trimEnd());
  });

  let settledOnce = false;
  const settle = async (exitCode: number | null, spawnError?: Error) => {
    if (settledOnce) return;
    settledOnce = true;
    clearTimeout(entry.timer);
    if (entry.killTimer) clearTimeout(entry.killTimer);
    const outcome = parser.finish();
    if (spawnError) outcome.error = spawnError.message;
    else if (candidate.error === 'Timed out.') outcome.error = 'Timed out.';
    await finalizeCandidate(run, candidate, outcome, exitCode, stderrTail, entry.cancelled);
    let stored: DocumentRunRecord | null = null;
    try {
      stored = await storeCandidateResult(projectRoot, run.id, candidate, active);
    } catch (err) {
      console.warn('[documents] failed to write run record:', err);
    }
    sendEvent(win, { type: 'candidate', projectRoot, runId: run.id, candidate });
    if (stored && stored.status !== 'running') {
      sendEvent(win, { type: 'run', projectRoot, run: stored });
    }
    entry.resolveSettled();
  };

  proc.on('close', (code) => void settle(code));
  proc.on('error', (err) => void settle(1, err));
}

export async function dispatchDocumentRun(
  win: BrowserWindow,
  args: DispatchDocumentRunArgs,
): Promise<DocumentRunRecord> {
  const { projectRoot } = args;
  const documentPath = validateDocumentPath(args.documentPath);
  if (typeof args.instruction !== 'string' || !args.instruction.trim())
    throw new Error('instruction must be a non-empty string');
  if (args.instruction.length > MAX_INSTRUCTION_CHARS) throw new Error('instruction is too long');
  const instruction = args.instruction;
  let scope = validateScope(args.scope, documentPath);
  let refinement: DocumentRunRecord['refinement'];
  if (args.refinement !== undefined) {
    if (!args.refinement || typeof args.refinement !== 'object')
      throw new Error('refinement must identify a candidate');
    const source = args.refinement as Record<string, unknown>;
    refinement = {
      runId: validateRunId(source.runId),
      candidateId: validateCandidateId(source.candidateId),
    };
    // A rewritten candidate has different lines. Review the entire revision.
    scope = validateScope({ wholeDocument: true }, documentPath);
  }
  let merge: DocumentRunRecord['merge'];
  if (args.merge !== undefined) {
    if (refinement) throw new Error('A run refines a proposal or merges proposals, not both.');
    merge = validateMerge(args.merge);
    // The merged version is judged as a whole, not against the original passage.
    scope = validateScope({ wholeDocument: true }, documentPath);
  }
  const specs = validateCandidateSpecs(args.candidates);
  if (refinement || merge) {
    // A revision or a merge is a fresh one-shot: the warm main session is
    // neither resumed nor moved on to an unaccepted proposal.
    for (const spec of specs) {
      spec.isMain = false;
      spec.sessionId = undefined;
      spec.sessionLastSha = undefined;
    }
  }
  if (specs.filter((s) => s.isMain).length > 1) throw new Error('Only one main candidate per run');
  for (const spec of specs) validateCommand(spec.command);

  return withRepoLock(projectRoot, async () => {
    let sourceRun: DocumentRunRecord | undefined;
    let sourceContent: string | undefined;
    let mergeCandidates: MergeCandidateInput[] | undefined;
    const sourceRunId = refinement?.runId ?? merge?.runId;
    if (sourceRunId) {
      sourceRun = requireRunRecord(projectRoot, sourceRunId);
      if (typeof sourceRun.instruction !== 'string')
        throw new Error('The original proposal has an invalid instruction.');
      if (sourceRun.documentPath !== documentPath)
        throw new Error('The candidate belongs to another document.');
      if (sourceRun.status !== 'finished' && sourceRun.status !== 'stale')
        throw new Error(
          `Only proposals awaiting review can be ${refinement ? 'refined' : 'merged'}.`,
        );
    }
    if (refinement && sourceRun) {
      const source = sourceRun.candidates.find((c) => c.id === refinement.candidateId);
      if (source?.status !== 'done' || !source.commitSha)
        throw new Error('The candidate has no completed proposal to refine.');
      const content = await getDocumentAtCommit(projectRoot, source.commitSha, documentPath);
      if (content === null) throw new Error('The proposal document no longer exists.');
      sourceContent = content;
    }
    if (merge && sourceRun) {
      mergeCandidates = await mergeInputs(projectRoot, sourceRun, merge.candidateIds);
    }
    if (!fs.existsSync(path.join(projectRoot, documentPath)))
      throw new Error(`Document not found: ${documentPath}`);
    if (specs.some((s) => s.isMain) && mainSessionBusy(projectRoot)) {
      throw new Error(
        'The main session is still working on an earlier run. Wait for it or cancel that run first.',
      );
    }
    // Retain the canonical ancestor, so acceptance integrates both the original
    // proposal and its refinement. Dispatch never changes the canonical checkout.
    const baseSha = sourceRun?.baseSha ?? (await commitPendingEdits(projectRoot));
    // Candidate worktrees are made from `baseSha`, and untracked files are
    // deliberately not swept into it: without this the agents would be asked to
    // edit a file that is not there and every proposal would come back empty.
    if (!(await gitOk(projectRoot, ['cat-file', '-e', `${baseSha}:${documentPath}`])))
      throw new Error(
        `${documentPath} is not committed yet. Commit it first — agents work in a copy of the last commit.`,
      );
    const runId = randomUUID();
    const run: DocumentRunRecord = {
      version: 1,
      id: runId,
      documentPath,
      createdAt: nowIso(),
      instruction,
      scope,
      baseSha,
      status: 'running',
      candidates: [],
      refinement,
      merge,
    };

    const prepared: {
      spec: DocumentCandidateSpec;
      candidate: DocumentCandidateRecord;
      codexHasFlags: boolean;
    }[] = [];
    try {
      for (const spec of specs) {
        const branch = candidateBranch(runId, spec.label);
        const worktreePath = spec.isMain
          ? await prepareMainWorktree(projectRoot, branch, baseSha)
          : await prepareAlternateWorktree(projectRoot, branch, baseSha);
        const candidate: DocumentCandidateRecord = {
          id: spec.id,
          label: spec.label,
          agentId: spec.agentId,
          agentName: spec.agentName,
          isMain: spec.isMain,
          model: spec.model,
          effort: spec.effort,
          branch,
          worktreePath,
          status: 'running',
          commitSha: null,
          startedAt: nowIso(),
        };
        run.candidates.push(candidate);
        // Asked here, while there is no run yet that could be cancelled in the meantime. Never
        // where a Docker agent writes: Codex is refused there, and with a version manager the
        // folder can choose what the command starts.
        const codexHasFlags =
          spec.agentId === 'codex' &&
          !!spec.effort &&
          !sandboxedWorktreeOf(projectRoot) &&
          (await codexExecHasFlags(spec.command, worktreePath));
        prepared.push({ spec, candidate, codexHasFlags });
        if (sourceContent !== undefined) {
          const target = path.join(worktreePath, documentPath);
          if (fs.realpathSync(target) !== path.join(fs.realpathSync(worktreePath), documentPath))
            throw new Error('Cannot refine a document through a symbolic link.');
          atomicWriteFileSync(target, sourceContent);
        }
      }
    } catch (err) {
      for (const { candidate } of prepared) await cleanupCandidate(projectRoot, candidate);
      throw err;
    }

    writeRunRecord(projectRoot, run);
    ensureDocumentLogsExclude(projectRoot);
    activeRuns.set(runId, { projectRoot, candidates: new Map(), spawning: true });

    try {
      for (const { spec, candidate, codexHasFlags } of prepared) {
        let catchUpDiff: string | undefined;
        if (spec.sessionId && spec.sessionLastSha && spec.sessionLastSha !== baseSha) {
          catchUpDiff = await git(projectRoot, [
            'diff',
            ...plainPatchArgs(),
            `${spec.sessionLastSha}..${baseSha}`,
            '--',
            literalPathspec(documentPath),
          ]).catch(() => undefined);
        }
        const prompt = buildDocumentPrompt({
          documentPath,
          scope,
          instruction,
          catchUpDiff,
          refinementInstruction: refinement ? sourceRun?.instruction : undefined,
          mergeCandidates,
          mergeInstruction: merge ? sourceRun?.instruction : undefined,
        });
        try {
          spawnCandidate(win, projectRoot, run, spec, candidate, prompt, codexHasFlags);
        } catch (err) {
          candidate.status = 'failed';
          candidate.error = errMessage(err);
          candidate.finishedAt = nowIso();
        }
      }
    } finally {
      // A candidate can settle while this loop awaits a catch-up diff. Until
      // the loop is done an empty candidate map does not mean the run ended,
      // so `spawning` held it open; release it here however the loop left.
      const stillActive = activeRuns.get(runId);
      if (stillActive) {
        stillActive.spawning = false;
        if (stillActive.candidates.size === 0) activeRuns.delete(runId);
      }
    }

    // The settle path writes the authoritative record, so merge in only the
    // candidates this function knows about — the ones whose spawn threw —
    // instead of writing the in-memory copy over it and resurrecting `running`.
    const stored = readRunRecord(projectRoot, runId) ?? run;
    for (const { candidate } of prepared) {
      if (candidate.status !== 'failed') continue;
      const idx = stored.candidates.findIndex((c) => c.id === candidate.id);
      if (idx >= 0) stored.candidates[idx] = candidate;
    }
    if (stored.status === 'running' && !activeRuns.has(runId)) {
      stored.status = 'finished';
      stored.finishedAt = stored.finishedAt ?? nowIso();
    }
    writeRunRecord(projectRoot, stored);
    sendEvent(win, { type: 'run', projectRoot, run: stored });
    return stored;
  });
}

/** Signals every candidate of a run; returns a promise that settles when they have exited. */
function killRun(runId: string): Promise<void> {
  const active = activeRuns.get(runId);
  if (!active) return Promise.resolve();
  const pending: Promise<void>[] = [];
  for (const entry of active.candidates.values()) {
    entry.cancelled = true;
    killCandidate(entry);
    pending.push(entry.settled);
  }
  return Promise.all(pending).then(() => undefined);
}

export function cancelDocumentRun(runId: unknown): void {
  void killRun(validateRunId(runId));
}

// --- Accept / reject ------------------------------------------------------

/** `Model` and `Effort` trailers, only when the run departed from the CLI's defaults. */
function modelTrailers(candidate: DocumentCandidateRecord): [string, string][] {
  const out: [string, string][] = [];
  if (candidate.model) out.push(['Model', candidate.model]);
  if (candidate.effort) out.push(['Effort', candidate.effort]);
  return out;
}

/**
 * The document as it stands at a commit, or null when the path is not there.
 * Null is an answer, not a swallowed error: the caller treats "cannot read the
 * base" the same as "the base moved".
 */
async function documentBlob(
  projectRoot: string,
  sha: string,
  documentPath: string,
): Promise<string | null> {
  try {
    return (await git(projectRoot, ['rev-parse', `${sha}:${documentPath}`])).trim();
  } catch {
    return null;
  }
}

/**
 * Every line of a composed document must come from the base or the candidate:
 * it is a mix of the two, never new prose. The renderer builds it, so this is
 * the one acceptance path git does not verify on its own — the check keeps a
 * renderer fault from being committed under the agent's name.
 */
function isMixOf(content: string, base: string, candidate: string): boolean {
  const known = new Set([...base.split('\n'), ...candidate.split('\n')].map((l) => l.trim()));
  return content.split('\n').every((line) => known.has(line.trim()));
}

/** The reader's choice when they declined some of a candidate's changes. */
export interface PartialAcceptance {
  content: string;
  accepted: number;
  total: number;
}

function validatePartial(value: unknown): PartialAcceptance | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') throw new Error('Invalid partial acceptance.');
  const { content, accepted, total } = value as Record<string, unknown>;
  if (typeof content !== 'string') throw new Error('The composed document must be a string.');
  if (content.trim() === '') throw new Error('A partial acceptance cannot empty the document.');
  if (content.length > 5_000_000) throw new Error('The document is too large to accept in parts.');
  if (
    !Number.isInteger(accepted) ||
    !Number.isInteger(total) ||
    (accepted as number) < 1 ||
    (total as number) < (accepted as number)
  )
    throw new Error('Invalid partial acceptance counts.');
  return { content, accepted: accepted as number, total: total as number };
}

function integrationMessage(run: DocumentRunRecord, candidate: DocumentCandidateRecord): string {
  const rationale = candidate.rationale;
  const lines = [
    commitTitle(bodyLine(rationale?.summary ?? ''), `Accept proposal from ${candidate.agentName}`),
    '',
  ];
  const section = (label: string, items: string[] | undefined) => {
    if (!items?.length) return;
    lines.push(label, ...items.map((c) => `- ${bodyLine(c)}`), '');
  };
  section('Changes:', rationale?.changes);
  section('Assumptions:', rationale?.assumptions);
  section('Open questions:', rationale?.questions);
  lines.push(
    trailerBlock([
      ['Run', run.id],
      ['Agent', candidate.agentName],
      ...modelTrailers(candidate),
      ['Candidate', candidate.label],
      ...(run.partialAcceptance
        ? ([
            ['Partial', `${run.partialAcceptance.accepted}/${run.partialAcceptance.total} changes`],
          ] as [string, string][])
        : []),
      ['Scope', scopeTrailer(run.scope)],
      ['Base', run.baseSha],
      ['Instruction', run.instruction.slice(0, 300)],
    ]),
  );
  return lines.join('\n');
}

export async function acceptDocumentCandidate(
  projectRoot: string,
  runIdRaw: unknown,
  candidateIdRaw: unknown,
  partialRaw?: unknown,
): Promise<{ sha: string }> {
  const runId = validateRunId(runIdRaw);
  const candidateId = validateCandidateId(candidateIdRaw);
  const partial = validatePartial(partialRaw);
  return withRepoLock(projectRoot, async () => {
    const run = requireRunRecord(projectRoot, runId);
    if (run.status === 'accepted') throw new Error('This run was already accepted.');
    if (run.status === 'rejected') throw new Error('This run was rejected.');
    if (activeRuns.has(runId)) throw new Error('Wait for every candidate to finish first.');
    const candidate = run.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new Error('Candidate not found');
    if (!candidate.commitSha) throw new Error('This candidate produced no change to accept.');
    if (!(await gitOk(projectRoot, ['cat-file', '-e', `${candidate.commitSha}^{commit}`])))
      throw new Error('The proposal commit no longer exists.');

    await commitPendingEdits(projectRoot);
    const head = await headSha(projectRoot);
    if (partial) {
      // The composition was made from the base, so it may only be written when
      // the document has not moved since. An unrelated commit is fine; a change
      // to this document is not, and merging a hand-picked mix three ways would
      // be guessing at which side each declined passage should come from.
      const baseBlob = await documentBlob(projectRoot, run.baseSha, run.documentPath);
      const headBlob = head ? await documentBlob(projectRoot, head, run.documentPath) : null;
      if (!baseBlob || baseBlob !== headBlob) {
        run.status = 'stale';
        writeRunRecord(projectRoot, run);
        throw new Error(
          'The document changed since this proposal was made, so the changes you picked no longer apply. Re-run it.',
        );
      }
      const [baseText, candidateText] = await Promise.all([
        getDocumentAtCommit(projectRoot, run.baseSha, run.documentPath),
        getDocumentAtCommit(projectRoot, candidate.commitSha, run.documentPath),
      ]);
      if (
        baseText === null ||
        candidateText === null ||
        !isMixOf(partial.content, baseText, candidateText)
      )
        throw new Error('The composed document does not match the proposal it came from.');
      const target = documentFilePath(projectRoot, run.documentPath);
      readRewritableText(target);
      atomicWriteFileSync(target, partial.content);
    } else if (head !== run.baseSha) {
      // The base moved: a three-way merge either applies cleanly or the
      // proposal is stale. Never leave a half-merged tree behind. Merging in
      // memory first keeps a change the user staged by hand from blocking it:
      // `git merge` refuses to start over any staged change at all.
      const merged = await mergeTrees(projectRoot, head ?? 'HEAD', candidate.commitSha);
      const documentPathspec = literalPathspec(run.documentPath);
      const ok =
        merged.kind === 'unknown'
          ? // git before 2.38 cannot merge in memory.
            await gitOk(projectRoot, ['merge', '--squash', '-q', candidate.commitSha])
          : merged.kind === 'clean' &&
            // An edit landing meanwhile stays, as with the merge.
            (await gitOk(projectRoot, ['diff', '--quiet', 'HEAD', '--', documentPathspec])) &&
            (await gitOk(projectRoot, ['checkout', '-q', merged.tree, '--', documentPathspec]));
      if (!ok) {
        // A merge that refused to start touched nothing, so an edit landing
        // meanwhile stays; a conflicting one left the document half-merged.
        await restorePaths(
          projectRoot,
          'HEAD',
          await changedSince(projectRoot, 'HEAD', [run.documentPath]),
        );
        run.status = 'stale';
        writeRunRecord(projectRoot, run);
        throw new Error(
          'The document changed since this proposal was made and the change no longer applies. Re-run it.',
        );
      }
    } else {
      await git(projectRoot, ['merge', '--squash', '-q', candidate.commitSha]);
    }

    run.status = 'accepted';
    run.acceptedCandidateId = candidateId;
    run.partialAcceptance = partial
      ? { accepted: partial.accepted, total: partial.total }
      : undefined;
    run.finishedAt = run.finishedAt ?? nowIso();
    writeRunRecord(projectRoot, run);
    try {
      await git(projectRoot, ['add', '-f', '--', runRecordRelPath(runId)]);
      // The proposal commit was verified to hold the document alone, so the
      // squash brought in exactly that path; a partial acceptance wrote that
      // same path itself.
      const paths = [run.documentPath, runRecordRelPath(runId)];
      if (await stageAnnotations(projectRoot)) paths.push(ANNOTATIONS_FILE);
      await commitPaths(projectRoot, integrationMessage(run, candidate), paths);
    } catch (err) {
      await unstage(projectRoot, [runRecordRelPath(runId), ANNOTATIONS_FILE]);
      await restorePaths(projectRoot, 'HEAD', [run.documentPath]);
      run.status = 'finished';
      run.acceptedCandidateId = undefined;
      run.partialAcceptance = undefined;
      writeRunRecord(projectRoot, run);
      throw new Error(`Integration commit failed: ${errMessage(err)}`);
    }
    const sha = (await git(projectRoot, ['rev-parse', 'HEAD'])).trim();
    for (const c of run.candidates) await cleanupCandidate(projectRoot, c);
    return { sha };
  });
}

export async function rejectDocumentRun(
  projectRoot: string,
  runIdRaw: unknown,
): Promise<DocumentRunRecord> {
  const runId = validateRunId(runIdRaw);
  // Let killed processes settle before their worktrees go away; a CLI that
  // ignores signals is not allowed to hold the rejection hostage.
  await Promise.race([
    killRun(runId),
    new Promise<void>((resolve) => setTimeout(resolve, SETTLE_WAIT_MS).unref?.()),
  ]);
  return withRepoLock(projectRoot, async () => {
    const run = requireRunRecord(projectRoot, runId);
    if (run.status === 'accepted') throw new Error('An accepted run cannot be rejected.');
    activeRuns.delete(runId);
    for (const c of run.candidates) await cleanupCandidate(projectRoot, c);
    run.status = 'rejected';
    run.finishedAt = run.finishedAt ?? nowIso();
    for (const c of run.candidates) {
      if (c.status === 'running') c.status = 'cancelled';
    }
    writeRunRecord(projectRoot, run);
    // Keep the record in history (it documents what was tried) without
    // touching content: a metadata-only commit the history view filters out.
    try {
      await git(projectRoot, ['add', '-f', '--', runRecordRelPath(runId)]);
      const paths = [runRecordRelPath(runId)];
      if (await stageAnnotations(projectRoot)) paths.push(ANNOTATIONS_FILE);
      await commitPaths(
        projectRoot,
        `Reject proposals\n\nParallel-Run: ${runId}\nParallel-Metadata: true`,
        paths,
      );
    } catch (err) {
      console.warn('[documents] could not commit rejected run record:', err);
    }
    return run;
  });
}

export function setDocumentCandidateNote(
  projectRoot: string,
  runIdRaw: unknown,
  candidateIdRaw: unknown,
  note: unknown,
): Promise<DocumentRunRecord> {
  const runId = validateRunId(runIdRaw);
  const candidateId = validateCandidateId(candidateIdRaw);
  if (typeof note !== 'string') throw new Error('note must be a string');
  return withCheckoutLock(projectRoot, async () => {
    const run = requireRunRecord(projectRoot, runId);
    const candidate = run.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new Error('Candidate not found');
    candidate.note = note.slice(0, 5_000) || undefined;
    writeRunRecord(projectRoot, run);
    return run;
  });
}

// --- History --------------------------------------------------------------

const TRAILER_RE = /^Parallel-([A-Za-z]+):\s*(.*)$/;

/**
 * Splits a commit body into prose and `Parallel-*` trailers. Only the last
 * paragraph counts as trailers, like git itself, so agent prose that happens
 * to contain a trailer-shaped line cannot re-attribute a commit. Exported
 * for tests.
 */
export function parseCommitBody(body: string): { text: string; trailers: Record<string, string> } {
  const trimmed = body.replace(/\s+$/, '');
  const paragraphs = trimmed.split(/\n\s*\n/);
  const last = paragraphs[paragraphs.length - 1] ?? '';
  const lastLines = last.split('\n').map((l) => l.trim());
  const isTrailerBlock = lastLines.length > 0 && lastLines.every((l) => TRAILER_RE.test(l));
  const trailers: Record<string, string> = {};
  if (isTrailerBlock) {
    for (const line of lastLines) {
      const m = TRAILER_RE.exec(line);
      if (m) trailers[m[1]] = m[2].trim();
    }
    paragraphs.pop();
  }
  return { text: paragraphs.join('\n\n').trim(), trailers };
}

export async function getDocumentHistory(
  projectRoot: string,
  documentPath: string,
  wholeProject: boolean,
  limit = 200,
): Promise<DocumentHistoryEntry[]> {
  const pathArgs = wholeProject
    ? ['--', '.', ':(exclude).parallel']
    : ['--', literalPathspec(documentPath)];
  let out = '';
  try {
    out = await git(projectRoot, [
      'log',
      `--max-count=${limit}`,
      '--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1f%b%x1e',
      ...pathArgs,
    ]);
  } catch {
    return [];
  }
  const entries: DocumentHistoryEntry[] = [];
  for (const record of out.split('\x1e')) {
    if (!record.trim()) continue;
    const [sha, shortSha, author, at, subject, body = ''] = record.replace(/^\n/, '').split('\x1f');
    if (!sha) continue;
    const { text, trailers } = parseCommitBody(body);
    entries.push({
      sha,
      shortSha,
      subject,
      body: text,
      author,
      timestamp: Number(at) || 0,
      trailers,
      manual: !trailers.Agent,
    });
  }
  return entries;
}

export async function getDocumentAtCommit(
  projectRoot: string,
  sha: string,
  documentPath: string,
): Promise<string | null> {
  try {
    return await git(projectRoot, ['show', `${sha}:${documentPath}`]);
  } catch {
    return null;
  }
}

/** Git's well-known empty tree, what a root commit is diffed against. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Unified diff of one document between two commits (`from` may be `<sha>^`). */
export async function getDocumentDiff(
  projectRoot: string,
  from: string,
  to: string,
  documentPath: string,
): Promise<string> {
  const pathspec = literalPathspec(documentPath);
  try {
    return await git(projectRoot, [
      'diff',
      '-U3',
      ...plainPatchArgs(),
      `${from}..${to}`,
      '--',
      pathspec,
    ]);
  } catch {
    // `<sha>^` does not exist for a root commit; the whole file is its change.
    if (!from.endsWith('^')) return '';
    return git(projectRoot, [
      'diff',
      '-U3',
      ...plainPatchArgs(),
      `${EMPTY_TREE}..${to}`,
      '--',
      pathspec,
    ]).catch(() => '');
  }
}

/** Every path a commit touched; both sides of a rename, as a revert undoes both. */
async function touchedPaths(projectRoot: string, sha: string): Promise<string[]> {
  const out = await git(projectRoot, [
    'show',
    '--format=',
    '--name-only',
    '--no-renames',
    '-z',
    sha,
  ]);
  return out.split('\0').filter(Boolean);
}

const isRunMetadata = (p: string) => p.startsWith('.parallel/');

/** The files reverting a commit changes: what it touched, run records aside. */
export async function getDocumentCommitFiles(projectRoot: string, sha: string): Promise<string[]> {
  return (await touchedPaths(projectRoot, sha)).filter((p) => !isRunMetadata(p));
}

/**
 * Reverts a commit's content changes with a new commit. Run records under
 * `.parallel/` are kept as they are: they document what happened, and the
 * revert itself becomes part of that history.
 */
export async function revertDocumentCommit(projectRoot: string, sha: string): Promise<string> {
  return withRepoLock(projectRoot, async () => {
    await commitPendingEdits(projectRoot);
    const subject = (await git(projectRoot, ['log', '-1', '--format=%s', sha])).trim();
    // The paths the commit touched are the ones the revert may undo; run
    // records are not among them.
    const touched = await touchedPaths(projectRoot, sha);
    const paths = touched.filter((p) => !isRunMetadata(p));
    // A failure is undone back to this index, not to HEAD: what the user
    // staged by hand stays staged.
    const before = (await git(projectRoot, ['write-tree'])).trim();
    try {
      await git(projectRoot, ['revert', '--no-commit', sha]);
      // Restore run records the reverted commit may have added or changed.
      await gitOk(projectRoot, ['checkout', '-q', 'HEAD', '--', '.parallel']);
      await gitOk(projectRoot, ['reset', '-q', '--', '.parallel']);
      if (paths.length === 0)
        throw new Error('This change only touched run records, so there is nothing to undo.');
      await commitPaths(projectRoot, `Revert "${subject}"\n\nParallel-Revert: ${sha}`, paths);
    } catch (err) {
      // Only what the revert changed: when git refused to start over a local
      // edit, that edit stays. Untracked files under .parallel (open proposals'
      // records, comments not yet committed) are never the revert's to remove.
      await restorePaths(projectRoot, before, await changedSince(projectRoot, before, touched));
      // A path-wise restore does not end the revert the way a reset does, and
      // the user's next commit would open with the revert's prepared message.
      await gitOk(projectRoot, ['update-ref', '-d', 'REVERT_HEAD']);
      const message = (await git(projectRoot, ['rev-parse', '--git-path', 'MERGE_MSG'])).trim();
      fs.rmSync(path.resolve(projectRoot, message), { force: true });
      throw new Error(`Could not undo this change: ${errMessage(err)}`);
    }
    return (await git(projectRoot, ['rev-parse', 'HEAD'])).trim();
  });
}

/** Saves tracked content edits as the same `Manual edits` commit made before a run. */
export async function commitDocumentEdits(projectRoot: string): Promise<void> {
  await withRepoLock(projectRoot, async () => {
    await commitPendingEdits(projectRoot);
  });
}

/**
 * Throws away the uncommitted edits to tracked content files: what the
 * "uncommitted edits" chip counts, and what the next run would otherwise
 * commit as `Manual edits`. Untracked files and everything under `.parallel/`
 * (run records, annotations) stay.
 */
export async function discardDocumentEdits(projectRoot: string): Promise<void> {
  await withRepoLock(projectRoot, async () => {
    await git(projectRoot, ['reset', '-q', ...CONTENT_PATHSPEC]);
    await git(projectRoot, ['checkout', '-q', ...CONTENT_PATHSPEC]);
  });
}

/** Kill every running proposal process; used on app quit. Resolves once they settled. */
export function stopAllDocumentRuns(): Promise<void> {
  return Promise.all([...activeRuns.keys()].map((runId) => killRun(runId))).then(() => undefined);
}
