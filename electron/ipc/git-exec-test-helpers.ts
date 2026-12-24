import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';

/** With what `exec` puts on the error it rejects with. */
type ExecError = Error & { code?: unknown; stdout?: string; stderr?: string };

type FakeExecFile = (
  file: string,
  args: string[],
  options: object,
  done: (err: ExecError | null, stdout: string, stderr: string) => void,
) => unknown;

/** `spawn` for tests that fake `execFile`: a process that ends the way the fake answers. */
export function spawnThrough(execFile: FakeExecFile) {
  return (file: string, args: string[], options: object): ChildProcess => {
    const stream = () => Object.assign(new EventEmitter(), { resume: () => undefined });
    const child = Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream() });
    execFile(file, args, options, (err, stdout, stderr) => {
      queueMicrotask(() => {
        const code = typeof err?.code === 'number' ? err.code : 1;
        child.stdout.emit('data', Buffer.from(stdout || (err?.stdout ?? '')));
        child.stderr.emit('data', Buffer.from(stderr || (err?.stderr ?? err?.message ?? '')));
        child.emit('close', err ? code : 0, null);
      });
    });
    return child as unknown as ChildProcess;
  };
}
