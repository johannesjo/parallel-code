import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isSecretPath, MAX_TASK_FILE_BYTES, readTaskFile } from './task-file.js';

let dir: string;
let task: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-file-'));
  task = path.join(dir, 'task');
  fs.mkdirSync(path.join(task, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(task, 'docs', 'plan.md'), '# Größe\n');
  fs.writeFileSync(path.join(dir, 'outside.md'), 'private');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('reads a text file by its relative or absolute path', async () => {
  const expected = { content: '# Größe\n', truncated: false };
  await expect(readTaskFile(task, 'docs/plan.md')).resolves.toEqual(expected);
  await expect(readTaskFile(task, path.join(task, 'docs', 'plan.md'))).resolves.toEqual(expected);
});

it('refuses files outside the task folder, through links too', async () => {
  fs.symlinkSync(path.join(dir, 'outside.md'), path.join(task, 'escape.md'));
  for (const name of ['../outside.md', path.join(dir, 'outside.md'), 'escape.md']) {
    await expect(readTaskFile(task, name)).rejects.toThrow('inside the task folder');
  }
});

it('refuses files that usually hold secrets, through links too', async () => {
  fs.writeFileSync(path.join(task, '.env'), 'KEY=1');
  fs.symlinkSync(path.join(task, '.env'), path.join(task, 'notes.md'));
  for (const name of ['.env', 'notes.md']) {
    await expect(readTaskFile(task, name)).rejects.toThrow('may hold secrets');
  }
});

it('knows secret names in any folder and case, and leaves ordinary files alone', () => {
  const secret = [
    '.env',
    'app/.env.local',
    '.ENV',
    '.envrc',
    '.git/config',
    '.npmrc',
    'certs/server.pem',
    'deploy.key',
    'id_ed25519',
    'config\\credentials.json',
    'secrets.yaml',
    'service-account-prod.json',
    'terraform.tfstate.backup',
    'prod.auto.tfvars',
    'prod.tfvars.json',
    'deploy/prod.env',
    'auth.json',
    '.zsh_history',
    'kubeconfig.yaml',
    'backup.gpg',
  ];
  const ordinary = [
    '.env.example',
    '.gitignore',
    'src/credentials.ts',
    'docs/secrets.md',
    'a.env.md',
    'src/service-account.ts',
    'docs/service-accounts.md',
  ];
  expect(secret.filter((name) => !isSecretPath(name))).toEqual([]);
  expect(ordinary.filter(isSecretPath)).toEqual([]);
});

it('refuses binary files and folders, and names a missing file plainly', async () => {
  fs.writeFileSync(path.join(task, 'app.bin'), Buffer.from([1, 0, 2]));
  await expect(readTaskFile(task, 'app.bin')).rejects.toThrow('Only text files');
  await expect(readTaskFile(task, 'docs')).rejects.toThrow('Not a file');
  await expect(readTaskFile(task, 'docs/gone.md')).rejects.toThrow('File not found: docs/gone.md');
});

it('sends only the start of a big file, without half a character at the cut', async () => {
  const start = 'a'.repeat(MAX_TASK_FILE_BYTES - 1);
  fs.writeFileSync(path.join(task, 'big.log'), `${start}ü and more`);
  await expect(readTaskFile(task, 'big.log')).resolves.toEqual({ content: start, truncated: true });
  fs.writeFileSync(path.join(task, 'fits.log'), `${start}b`);
  await expect(readTaskFile(task, 'fits.log')).resolves.toEqual({
    content: `${start}b`,
    truncated: false,
  });
});
