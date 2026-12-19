import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { listTaskImages, readTaskImage, taskImageError } from './task-image.js';

let dir: string;
let task: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-image-'));
  task = path.join(dir, 'task');
  fs.mkdirSync(path.join(task, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(task, 'shots', 'home.png'), Buffer.from([1, 2, 3]));
  fs.writeFileSync(path.join(dir, 'outside.png'), Buffer.from([9]));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('reads an image named relative to the task folder', async () => {
  await expect(readTaskImage(task, 'shots/home.png')).resolves.toBe('data:image/png;base64,AQID');
});

it('reads an image named by its absolute path inside the task folder', async () => {
  const file = path.join(task, 'shots', 'home.png');
  await expect(readTaskImage(task, file)).resolves.toBe('data:image/png;base64,AQID');
});

it('refuses an image outside the task folder', async () => {
  await expect(readTaskImage(task, '../outside.png')).rejects.toThrow('inside the task folder');
  await expect(readTaskImage(task, path.join(dir, 'outside.png'))).rejects.toThrow(
    'inside the task folder',
  );
});

it('refuses a link inside the task folder that leads out of it', async () => {
  fs.symlinkSync(path.join(dir, 'outside.png'), path.join(task, 'escape.png'));
  await expect(readTaskImage(task, 'escape.png')).rejects.toThrow('inside the task folder');
});

it('refuses files that are not images', async () => {
  fs.writeFileSync(path.join(task, 'notes.txt'), 'secret');
  await expect(readTaskImage(task, 'notes.txt')).rejects.toThrow('Only image files');
});

it('names a missing image plainly', async () => {
  await expect(readTaskImage(task, 'shots/gone.png')).rejects.toThrow(
    'File not found: shots/gone.png',
  );
});

it('reads an image whose name starts with two dots', async () => {
  fs.writeFileSync(path.join(task, '..shot.png'), Buffer.from([1, 2, 3]));
  await expect(readTaskImage(task, '..shot.png')).resolves.toBe('data:image/png;base64,AQID');
});

// Windows reports a path through a file as ENOENT ("File not found"), so it
// never produces the path-carrying system error this case needs.
it.skipIf(process.platform === 'win32')(
  'keeps host paths in system errors off the phone',
  async () => {
    const err = await readTaskImage(task, 'shots/home.png/x.png').catch((e: unknown) => e);
    expect(String(err)).toContain(task);
    expect(taskImageError(err)).toBe('Could not read the image');
    expect(taskImageError(new Error('File not found: a.png'))).toBe('File not found: a.png');
    expect(taskImageError(err, 'Could not read the task folder')).toBe(
      'Could not read the task folder',
    );
  },
);

it('lists the newest images first, ignored folders included, other checkouts left out', async () => {
  const write = (name: string, seconds: number) => {
    const file = path.join(task, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    fs.utimesSync(file, seconds, seconds);
  };
  fs.utimesSync(path.join(task, 'shots', 'home.png'), 100, 100);
  write('.playwright-mcp/login.jpeg', 300);
  write('test-results/run/after.png', 200);
  write('notes.txt', 400);
  write('node_modules/pkg/logo.png', 500);
  write('.git/logo.png', 500);
  write('.worktrees/other/shot.png', 500);
  fs.symlinkSync(path.join(dir, 'outside.png'), path.join(task, 'link.png'));
  await expect(listTaskImages(task)).resolves.toEqual([
    { path: '.playwright-mcp/login.jpeg', modifiedAt: 300_000 },
    { path: 'test-results/run/after.png', modifiedAt: 200_000 },
    { path: 'shots/home.png', modifiedAt: 100_000 },
  ]);
});
