import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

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
