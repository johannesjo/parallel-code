import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'vitest';

import { remoteBranchExists } from './pr-checkout.js';

describe('remoteBranchExists', () => {
  let repo = '';
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('matches the exact branch name on any remote', async () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-remote-ref-'));
    const git = (args: string[], input?: string) =>
      execFileSync('git', args, { cwd: repo, input, encoding: 'utf8' }).trim();
    git(['init', '--quiet']);
    // Any object will do; only the ref name matters.
    const object = git(['hash-object', '-w', '--stdin'], 'x');
    git(['update-ref', 'refs/remotes/upstream/session/jdoe/2026-12-03-fix-login', object]);

    expect(await remoteBranchExists(repo, 'session/jdoe/2026-12-03-fix-login')).toBe(true);
    expect(await remoteBranchExists(repo, 'session/jdoe')).toBe(false);
    expect(await remoteBranchExists(repo, 'session/jdoe/2026-12-03-fix')).toBe(false);
  });
});
