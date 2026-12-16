import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it } from 'vitest';
import { detectMainBranch } from './git-diff-base.js';

const PROMPT_VARS = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'SSH_ASKPASS_REQUIRE'];
// Set in the environment, it would replace the fake ssh configured below.
const CLEARED_VARS = [...PROMPT_VARS, 'GIT_SSH_COMMAND'];
const dirs: string[] = [];
const savedEnv = Object.fromEntries(CLEARED_VARS.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

// It runs unasked, about once a minute while origin/HEAD is stale: a credential
// manager or an askpass helper asked to prompt would pop a dialog each time.
// The fake ssh is a POSIX shell script.
it.skipIf(process.platform === 'win32')(
  'asks the remote for its default branch without letting it prompt for credentials',
  async () => {
    for (const name of CLEARED_VARS) Reflect.deleteProperty(process.env, name);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-diff-base-'));
    dirs.push(root);
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );
    git(repo, 'remote', 'add', 'origin', 'ssh://example.invalid/repo.git');
    // Stale: the remote's default branch was renamed since the clone.
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone');
    // Stands in for ssh, and records what a prompting helper would see.
    const seen = path.join(root, 'ssh-env');
    const ssh = path.join(root, 'fake-ssh.sh');
    fs.writeFileSync(ssh, `#!/bin/sh\nenv > '${seen}'\nexit 1\n`, { mode: 0o755 });
    git(repo, 'config', 'core.sshCommand', ssh);

    expect(await detectMainBranch(repo)).toBe('main');

    const env = fs.readFileSync(seen, 'utf8');
    expect(env).toMatch(/^GIT_TERMINAL_PROMPT=0$/m);
    expect(env).toMatch(/^GCM_INTERACTIVE=never$/m);
    expect(env).toMatch(/^SSH_ASKPASS_REQUIRE=never$/m);
  },
);
