import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { taskResources } from '../task-resources/controller.js';
import { exec, execFileSync, inOperation, runGit, spawnGit } from './git-exec.js';

const ELECTRON_DIR = path.join(__dirname, '..');

/** Tests, and what only they use. */
const TEST_FILE = /(?:\.test|-test-helpers)\.ts$/;

function backendSources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...backendSources(full));
    else if (entry.name.endsWith('.ts') && !TEST_FILE.test(entry.name)) files.push(full);
  }
  return files;
}

/** A call whose first argument is the literal 'git', and the callee's name. */
const GIT_CALL = /([A-Za-z_$][\w$.]*)\(\s*['"]git['"]\s*,/g;
/** A logger's category, as in logDebug('git', …), names no command. */
const LOGGER = /(^|\.)(log\w*|debug|info|warn|error)$/;

function importsFromGitExec(source: string, name: string): boolean {
  return new RegExp(
    `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'(?:\\.{1,2}/)+(?:ipc/)?git-exec\\.js'`,
  ).test(source);
}

describe('git-exec', () => {
  // Only its runners harden git in a worktree a Docker agent could write; a
  // module running git another way would trust what the agent planted.
  it('is the only way backend modules run git', () => {
    const bypasses: string[] = [];
    for (const file of backendSources(ELECTRON_DIR)) {
      if (path.basename(file) === 'git-exec.ts') continue;
      const source = fs.readFileSync(file, 'utf8');
      for (const [, callee] of source.matchAll(GIT_CALL)) {
        if (LOGGER.test(callee)) continue;
        const shared = callee === 'exec' || callee === 'execFileSync';
        if (shared && importsFromGitExec(source, callee)) continue;
        bypasses.push(`${path.relative(ELECTRON_DIR, file)}: ${callee}('git', …)`);
      }
    }
    expect(bypasses).toEqual([]);
  });

  it('finds a bypass', () => {
    const source =
      "import { execFile } from 'child_process';\nexecFile(\n  'git',\n  ['status'],\n);";
    const callees = [...source.matchAll(GIT_CALL)].map(([, callee]) => callee);
    expect(callees).toEqual(['execFile']);
    expect(importsFromGitExec("import { exec } from './git-exec.js';", 'exec')).toBe(true);
    expect(importsFromGitExec("import { exec } from './other.js';", 'exec')).toBe(false);
  });
});

describe('the task group of hooks', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function repository(): string {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'git-exec-'));
    dirs.push(cwd);
    execFileSync('git', ['init', '-q'], { cwd });
    return cwd;
  }

  const identity = ['user.name=Test', 'user.email=test@example.com'].flatMap((c) => ['-c', c]);
  const commit = [...identity, 'commit', '--allow-empty', '-m', 'base'];

  it('tracks the git commands that can run them like the work of a task', async () => {
    const cwd = repository();
    const track = vi.spyOn(taskResources, 'track');
    const committing = exec('git', commit, { cwd });
    await committing;
    const merging = exec('git', ['merge', 'HEAD'], { cwd });
    await merging;
    const checkout = exec('git', ['checkout', '-b', 'other'], { cwd });
    await checkout;
    const adding = exec('git', ['worktree', 'add', '-b', 'task', 'tree'], { cwd });
    await adding;
    const pushing = spawnGit(['push', 'nowhere'], { cwd, stdio: 'ignore' });
    await new Promise((resolve) => pushing.once('close', resolve));
    // As the app merges a task, or updates one from its base.
    await inOperation('id', () => runGit(['rebase', 'HEAD'], { cwd }));
    expect(track.mock.calls.map(([pid]) => pid)).toEqual([
      committing.child.pid,
      merging.child.pid,
      checkout.child.pid,
      adding.child.pid,
      pushing.pid,
      expect.any(Number),
    ]);
    // Or hooks in several checkouts would share the limits of one task.
    const checkouts = new Set(track.mock.calls.map(([, taskGroup]) => taskGroup));
    expect([...checkouts]).toEqual([path.basename(cwd)]);
  });

  it('leaves the reads behind the app window alone', async () => {
    const cwd = repository();
    execFileSync('git', commit, { cwd });
    const track = vi.spyOn(taskResources, 'track');
    await exec('git', ['status'], { cwd });
    await exec('git', ['merge-base', 'HEAD', 'HEAD'], { cwd });
    await exec('git', ['worktree', 'list'], { cwd });
    expect(track).not.toHaveBeenCalled();
  });
});
