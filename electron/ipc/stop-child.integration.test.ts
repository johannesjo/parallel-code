// Stops real processes in the way of the system it runs on. CI runs it on Windows too.

import { spawn } from 'child_process';
import { once } from 'events';
import { expect, it, onTestFinished, vi } from 'vitest';
import { isAlive } from './merge-test-helpers.js';
import { stopChild } from './stop-child.js';

/**
 * Starts another process, says its pid, and goes on like it until stopped. Detached on
 * Windows, as Node has its other children there end with it, however it is stopped.
 */
const PARENT = `
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'inherit',
    detached: process.platform === 'win32',
  });
  console.log(child.pid);
  setInterval(() => {}, 1000);
`;

it.each([
  ['', false],
  [' at once when the app quits', true],
])('stops a process and what it started%s', async (_, immediate) => {
  const parent = spawn(process.execPath, ['-e', PARENT], {
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  const closed = once(parent, 'close');
  const [printed] = await once(parent.stdout, 'data');
  const pids = [Number(parent.pid), Number(String(printed))];
  onTestFinished(() => pids.filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
  expect(pids.map(isAlive)).toEqual([true, true]);

  stopChild(parent, immediate);
  // Comes only once neither holds the output any more.
  await closed;
  await vi.waitFor(() => expect(pids.map(isAlive)).toEqual([false, false]), 5_000);
});
