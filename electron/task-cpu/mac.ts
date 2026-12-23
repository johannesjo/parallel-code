import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { TaskCpuBackend } from './types.js';

const run = promisify(execFile);

/** macOS releases the helper's Mach suspension tokens when it exits. */
export function createMacTaskCpuBackend(onError: (message: string) => void): TaskCpuBackend {
  const executable = fileURLToPath(new URL('./mac-helper', import.meta.url)).replace(
    '/app.asar/',
    '/app.asar.unpacked/',
  );
  let gate: string | undefined;
  let roots: readonly number[] = [];
  let percent: number | null = null;
  let helper: ChildProcessWithoutNullStreams | undefined;
  let standby: (() => void) | undefined;
  function configure() {
    if (helper && percent !== null) helper.stdin.write([percent, ...roots].join(' ') + '\n');
  }
  function stop() {
    percent = null;
    const child = helper;
    helper = undefined;
    gate = undefined;
    child?.stdin.end();
  }
  return {
    setRoots(next) {
      roots = [...next.keys()];
      configure();
    },
    wrapCommand(command, args) {
      return gate && percent !== null && percent < 100
        ? { command: executable, args: ['exec', gate, command, ...args] }
        : { command, args };
    },
    async waitForLaunch() {
      if (gate && percent !== null && percent < 100) {
        await run(executable, ['exec', gate, '/usr/bin/true']);
      }
    },
    async setPercent(value) {
      if (value === null) {
        percent = null;
        const child = helper;
        if (!child) return;
        // The dormant helper keeps identities for orphaned children. Its
        // acknowledgement follows release of every current stop.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
          standby = () => {
            clearTimeout(timer);
            standby = undefined;
            resolve();
          };
          child.stdin.write('off\n');
        });
        return;
      }
      percent = value;
      if (!helper) {
        const gatePath = join(tmpdir(), `parallel-code-cpu-${randomUUID()}`);
        const child = spawn(executable, [gatePath], { stdio: 'pipe' });
        helper = child;
        await new Promise<void>((resolve, reject) => {
          let started = false;
          let error = '';
          const startup = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('The macOS CPU limiter did not start in time.'));
          }, 3000);
          child.stderr.setEncoding('utf8').on('data', (data: string) => {
            error = (error + data).slice(-1024);
          });
          child.stdin.on('error', () => {
            // A broken pipe precedes close, which reports the helper's error.
          });
          child.once('error', (err) => {
            error = err.message;
          });
          child.once('close', () => {
            clearTimeout(startup);
            if (started) rmSync(gatePath, { force: true });
            if (gate === gatePath) gate = undefined;
            standby?.();
            const message = error.trim() || 'The macOS CPU limiter stopped.';
            if (!started) reject(new Error(message));
            else if (helper === child && percent !== null) onError(message);
            if (helper === child) helper = undefined;
          });
          createInterface({ input: child.stdout }).on('line', (line) => {
            if (line === 'ready') {
              clearTimeout(startup);
              started = true;
              if (helper === child) gate = gatePath;
              resolve();
            } else if (line === 'off') {
              standby?.();
            }
          });
        });
      }
      configure();
    },
    dispose: stop,
  };
}
