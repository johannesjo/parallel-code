import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';

type FakeExecFile = (
  file: string,
  args: string[],
  options: object,
  done: (err: Error | null, stdout: string, stderr: string) => void,
) => unknown;

/** `spawn` for tests that fake `execFile`: a process that ends the way the fake answers. */
export function spawnThrough(execFile: FakeExecFile) {
  return (file: string, args: string[], options: object): ChildProcess => {
    const stream = () => Object.assign(new EventEmitter(), { resume: () => undefined });
    const child = Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream() });
    execFile(file, args, options, (err, stdout, stderr) => {
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from(stdout));
        child.stderr.emit('data', Buffer.from(stderr || (err?.message ?? '')));
        child.emit('close', err ? 1 : 0, null);
      });
    });
    return child as unknown as ChildProcess;
  };
}
