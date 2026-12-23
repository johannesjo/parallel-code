import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { parseProcStat } from '../ipc/process-stats.js';
import type { TaskCpuBackend } from './types.js';

// The weight systemd gives its own background.slice. The app and the user's other
// programs have 100, so tasks still get every idle core but never crowd them out.
const TASKS_WEIGHT = 30;

// The controller replaces a failed backend. Keep the exact task cgroup available
// to its successor, even when only orphaned workers keep that cgroup populated.
let retiredScope: { group: string; closed: Promise<void> } | undefined;

// systemd owns the scope. Its delegated child "tasks" is ours: cpu.max limits all
// tasks together, and each task's own cgroup inside gets an equal share of it.
// A cgroup with children may not hold processes, so the keeper sits next to it.
// Its blocking read keeps the scope alive between tasks and releases the limit on app exit.
// No braces around variables: recent versions of systemd-run expand those themselves.
const startScope = `
scope=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
case "$scope" in */"$1") ;; *) exit 1 ;; esac
tasks="$scope/tasks"
if [ -n "$2" ] && [ -d "$2/tasks" ] && { printf '0\\n' > "$2/keeper/cgroup.procs"; }; then
  tasks="$2/tasks"
else
  [ -z "$2" ] || [ ! -d "$2/tasks" ] || exit 1
  mkdir "$scope/keeper" "$tasks"
  printf '0\\n' > "$scope/keeper/cgroup.procs"
  printf '+cpu\\n' > "$scope/cgroup.subtree_control"
  printf '+cpu\\n' > "$tasks/cgroup.subtree_control"
fi
printf '%s\\n' "$tasks"
IFS= read -r ignored || :
printf 'max 100000\\n' > "$tasks/cpu.max"
`;

const run = promisify(execFile);

function openScope(previous: string | undefined, onClose: (reason: string) => void) {
  const unit = `parallel-code-tasks-${randomUUID()}.scope`;
  const child = spawn('systemd-run', [
    '--user',
    '--scope',
    '--quiet',
    `--unit=${unit}`,
    '--property=Delegate=cpu',
    `--property=CPUWeight=${TASKS_WEIGHT}`,
    '/bin/sh',
    '-eu',
    '-c',
    startScope,
    'parallel-code',
    unit,
    previous ? dirname(previous) : '',
  ]);
  let detail = '';
  child.stderr.on('data', (data: Buffer) => {
    detail = (detail + data).slice(-1000);
  });
  const reader = createInterface({ input: child.stdout });
  const ready = new Promise<string>((resolve, reject) => {
    reader.once('line', (group: string) => {
      if (
        group === previous ||
        (group.startsWith('/sys/fs/cgroup/') && group.endsWith(`/${unit}/tasks`))
      )
        resolve(group);
      else reject(new Error('Invalid task cgroup path returned by systemd.'));
    });
    const fail = (reason: string) => {
      const message = `Task CPU limiting requires a systemd user session with the cgroup v2 CPU controller delegated. ${reason}`;
      reject(new Error(message));
      onClose(message);
    };
    child.once('error', (err) => fail(err.message));
    child.once('close', () => fail(detail.trim() || 'The task CPU scope closed.'));
  });
  const timeout = setTimeout(() => child.kill(), 10000);
  const close = () => child.stdin.end();
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  return { ready: ready.finally(() => clearTimeout(timeout)), close, closed };
}

// The user manager can own the scope even if our login session cannot move its
// children there. Try it once instead of failing with every task.
async function probe(tasks: string) {
  const args = ['-c', 'printf "0\\n" > "$1"', 'parallel-code'];
  try {
    await run('/bin/sh', [...args, `${dirname(tasks)}/keeper/cgroup.procs`], { timeout: 5000 });
  } catch {
    throw new Error(
      'Tasks launched by Parallel Code cannot enter the task CPU cgroup. Start Parallel Code from your systemd user session with CPU delegation enabled.',
    );
  }
}

function vanished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ESRCH';
}

function whileAlive<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (!vanished(error)) throw error;
  }
}

function identity(pid: number) {
  return whileAlive(() => parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8')));
}

// A newly registered root is a process the app just spawned. Capture its birth
// time and check its parent so a stale registration cannot adopt an unrelated PID.
function rootStart(pid: number) {
  const row = identity(pid);
  return row?.ppid === process.pid ? row.startTicks : undefined;
}

function groupOf(pid: number | 'self') {
  const text = whileAlive(() => readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
  const path = text?.match(/^0::(\/.*)$/m)?.[1];
  return path && !path.split('/').includes('..') ? `/sys/fs/cgroup${path}` : undefined;
}

function members(group: string): number[] {
  return (whileAlive(() => readFileSync(`${group}/cgroup.procs`, 'utf8'))?.match(/\d+/g) ?? []).map(
    Number,
  );
}

function move(pid: number, start: number, group: string) {
  if (identity(pid)?.startTicks !== start) return false;
  try {
    writeFileSync(`${group}/cgroup.procs`, String(pid));
    return true;
  } catch (error) {
    if (vanished(error) && identity(pid)?.startTicks !== start) return false;
    throw error;
  }
}

/** A process the app started for a task. `cgroup` is the name of the task's own cgroup. */
interface TaskRoot {
  start: number | undefined;
  cgroup: string;
}

type ProcStat = NonNullable<ReturnType<typeof parseProcStat>>;

// The task cgroup a process belongs in because its parent is there, or because
// it was started in the private session of a registered root and then orphaned.
// The session proves that only while the original leader is still alive.
function taskGroupOf(
  { ppid, sessionId }: ProcStat,
  enrolled: ReadonlyMap<number, string>,
  roots: ReadonlyMap<number, TaskRoot>,
) {
  const parentGroup = enrolled.get(ppid);
  if (parentGroup && groupOf(ppid) === parentGroup) return parentGroup;
  if (sessionId === undefined) return;
  const birth = roots.get(sessionId)?.start;
  const leader = birth === undefined ? undefined : identity(sessionId);
  const leaderGroup = enrolled.get(sessionId);
  if (leader?.sessionId !== sessionId || leader.startTicks !== birth) return;
  if (leaderGroup && groupOf(sessionId) === leaderGroup) return leaderGroup;
}

// Move parents first. A fork after its parent's move stays in the same task.
// Enumerating the app's cgroups after each wave finds earlier forks, including
// children created by non-leader threads. Leave separately managed cgroups alone.
function adopt(
  roots: ReadonlyMap<number, TaskRoot>,
  tasks: string,
  appGroups: ReadonlySet<string | undefined>,
) {
  // shortcut: a finished task leaves an empty cgroup (a few KB per core) until the
  // app quits; remove it with the task's last process if that ever adds up.
  for (const [pid, { start, cgroup }] of roots) {
    if (start === undefined || !appGroups.has(groupOf(pid))) continue;
    const group = `${tasks}/${cgroup}`;
    mkdirSync(group, { recursive: true });
    move(pid, start, group);
  }
  const groups = new Set(Array.from(roots.values(), ({ cgroup }) => `${tasks}/${cgroup}`));
  let moved;
  do {
    moved = false;
    const enrolled = new Map<number, string>();
    for (const group of groups) for (const pid of members(group)) enrolled.set(pid, group);
    for (const pid of [...appGroups].flatMap((group) => (group ? members(group) : []))) {
      const row = identity(pid);
      if (row?.startTicks === undefined) continue;
      const group = taskGroupOf(row, enrolled, roots);
      if (group && appGroups.has(groupOf(pid)) && move(pid, row.startTicks, group)) moved = true;
    }
  } while (moved);
}

export function createLinuxTaskCpuBackend(onError: (message: string) => void): TaskCpuBackend {
  // A new process starts in the app's cgroup. Electron moves the app to another
  // one while it starts, so keep all that were seen, not only the first.
  const appGroups = new Set([groupOf('self')]);
  let roots = new Map<number, TaskRoot>();
  let scope: ReturnType<typeof openScope> | undefined;
  let tasks: string | undefined;
  let disposed = false;
  let pending = Promise.resolve();

  function enroll(added: ReadonlyMap<number, TaskRoot>) {
    if (!tasks || !added.size) return;
    appGroups.add(groupOf('self'));
    adopt(added, tasks, appGroups);
  }

  async function open() {
    const previous = retiredScope;
    // The old keeper clears cpu.max on EOF. Wait before restoring its budget.
    if (previous) await previous.closed;
    if (disposed) return;
    const opening = openScope(previous?.group, (reason) => {
      if (scope !== opening) return;
      scope = undefined;
      if (!tasks) return;
      retiredScope = { group: tasks, closed: opening.closed };
      onError(reason);
    });
    // A replacement may enter the surviving group and then fail its probe.
    // In that case the next retry must wait for this keeper's cleanup too.
    if (previous) previous.closed = opening.closed;
    scope = opening;
    try {
      const path = await opening.ready;
      await probe(path);
      if (disposed) return;
      if (scope !== opening) throw new Error('The task CPU scope closed during activation.');
      tasks = path;
      retiredScope = undefined;
    } catch (error) {
      opening.close();
      throw error;
    }
    enroll(roots);
  }

  async function apply(percent: number | null) {
    if (!disposed && !tasks) await open();
    if (disposed || !tasks) return;
    try {
      const quota = percent === null ? 'max' : percent * Math.max(1, cpus().length) * 1000;
      writeFileSync(`${tasks}/cpu.max`, `${quota} 100000`);
    } catch (error) {
      if (percent !== null || !vanished(error)) throw error;
    }
  }

  return {
    setPercent(percent) {
      const applied = pending.then(() => apply(percent));
      pending = applied.catch(() => {});
      return applied;
    },
    setRoots(next) {
      const known = new Map<number, TaskRoot>();
      const added = new Map<number, TaskRoot>();
      try {
        for (const [pid, cpuGroup] of next) {
          let root = roots.get(pid);
          if (!root) {
            root = { start: rootStart(pid), cgroup: `task-${cpuGroup.replace(/[^\w-]/g, '_')}` };
            added.set(pid, root);
          }
          known.set(pid, root);
        }
        enroll(added);
      } catch (error) {
        onError(String(error));
      }
      roots = known;
    },
    dispose() {
      disposed = true;
      if (tasks) {
        try {
          writeFileSync(`${tasks}/cpu.max`, 'max 100000');
        } catch (error) {
          if (!vanished(error)) onError(String(error));
        }
      }
      if (scope && tasks) retiredScope = { group: tasks, closed: scope.closed };
      tasks = undefined;
      scope?.close();
      scope = undefined;
    },
  };
}
