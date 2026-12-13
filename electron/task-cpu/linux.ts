import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { parseProcStat } from '../ipc/process-stats.js';
import type { TaskCpuBackend } from './types.js';

// The controller replaces a failed backend. Keep the exact task cgroup available
// to its successor, even when only orphaned workers keep that cgroup populated.
let retiredScope: { group: string; closed: Promise<void> } | undefined;

// systemd owns the scope. Its delegated child is ours to update through cpu.max.
// A blocking read keeps the cgroup alive between tasks and releases its quota on app exit.
const startScope = `
scope=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
case "$scope" in */"$1") ;; *) exit 1 ;; esac
tasks="$scope/tasks"
if [ -n "$2" ] && [ -d "$2" ] && { printf '0\\n' > "$2/cgroup.procs"; }; then
  tasks=$2
else
  [ ! -d "$2" ] || exit 1
  mkdir "$tasks"
  printf '0\\n' > "$tasks/cgroup.procs"
  printf '+cpu\\n' > "$scope/cgroup.subtree_control"
fi
printf '%s\\n' "$tasks"
IFS= read -r ignored || :
printf 'max 100000\\n' > "$tasks/cpu.max"
`;

const run = promisify(execFile);

function scopedCommand(group: string, command: string, args: string[]) {
  return {
    command: '/bin/sh',
    args: [
      '-c',
      'printf "0\\n" > "$1" || exit 1; shift; exec "$@"',
      'parallel-code',
      `${group}/cgroup.procs`,
      command,
      ...args,
    ],
  };
}

function openScope(previous: string | undefined, onClose: (reason: string) => void) {
  const unit = `parallel-code-tasks-${randomUUID()}.scope`;
  const child = spawn('systemd-run', [
    '--user',
    '--scope',
    '--quiet',
    `--unit=${unit}`,
    '--property=Delegate=cpu',
    '/bin/sh',
    '-eu',
    '-c',
    startScope,
    'parallel-code',
    unit,
    previous ?? '',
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

// Move parents first. A fork after its parent's move inherits the quota.
// Enumerating the source cgroup after each wave finds earlier forks, including
// children created by non-leader threads. Leave separately managed cgroups alone.
function adopt(roots: ReadonlyMap<number, number | undefined>, group: string, appGroup: string) {
  for (const [pid, start] of roots) {
    if (start === undefined) continue;
    if (groupOf(pid) === appGroup) move(pid, start, group);
  }
  let moved;
  do {
    moved = false;
    const enrolled = new Set(members(group));
    for (const pid of members(appGroup)) {
      const row = identity(pid);
      if (row?.startTicks === undefined) continue;
      if (!enrolled.has(row.ppid) || groupOf(row.ppid) !== group) {
        // A background worker may already be reparented. Its private session
        // identifies it only while our original registered leader is still alive.
        const sid = row.sessionId;
        if (sid === undefined || !enrolled.has(sid)) continue;
        const birth = roots.get(sid);
        const leader = birth === undefined ? undefined : identity(sid);
        if (
          !leader ||
          leader.sessionId !== sid ||
          leader.startTicks !== birth ||
          groupOf(sid) !== group
        )
          continue;
      }
      if (groupOf(pid) === appGroup && move(pid, row.startTicks, group)) moved = true;
    }
  } while (moved);
}

export function createLinuxTaskCpuBackend(onError: (message: string) => void): TaskCpuBackend {
  let appGroup: string | undefined;
  let roots = new Map<number, number | undefined>();
  let scope: ReturnType<typeof openScope> | undefined;
  let group: string | undefined;
  let enabled = false;
  let disposed = false;
  let pending = Promise.resolve();

  async function apply(percent: number | null) {
    if (disposed) return;
    if (percent !== null && !group) {
      appGroup = groupOf('self');
      if (!appGroup) throw new Error('Task CPU limiting requires the Linux cgroup v2 hierarchy.');
      const previous = retiredScope;
      // The old keeper clears cpu.max on EOF. Wait before restoring its budget.
      if (previous) await previous.closed;
      if (disposed) return;
      const opening = openScope(previous?.group, (reason) => {
        if (scope !== opening) return;
        if (group) retiredScope = { group, closed: opening.closed };
        scope = undefined;
        if (enabled) onError(reason);
        else group = undefined;
      });
      // A replacement may enter the surviving group and then fail its probe.
      // In that case the next retry must wait for this keeper's cleanup too.
      if (previous) previous.closed = opening.closed;
      scope = opening;
      try {
        const path = await opening.ready;
        if (disposed) return;
        // The user manager can own this scope even if our login session cannot
        // move its children there. Exercise the actual launch path before enabling.
        const probe = scopedCommand(path, '/bin/sh', ['-c', 'exit 0']);
        try {
          await run(probe.command, probe.args, { timeout: 5000 });
        } catch {
          throw new Error(
            'Tasks launched by Parallel Code cannot enter the task CPU cgroup. Start Parallel Code from your systemd user session with CPU delegation enabled.',
          );
        }
        if (disposed) return;
        if (scope !== opening) throw new Error('The task CPU scope closed during activation.');
        group = path;
        retiredScope = undefined;
      } catch (error) {
        opening.close();
        throw error;
      }
    }
    if (!group) return;
    if (percent !== null && !enabled && appGroup) {
      adopt(roots, group, appGroup);
    }
    try {
      const quota = percent === null ? 'max' : percent * Math.max(1, cpus().length) * 1000;
      writeFileSync(`${group}/cpu.max`, `${quota} 100000`);
    } catch (error) {
      if (percent !== null || !vanished(error)) throw error;
    }
    enabled = percent !== null;
    if (!scope) group = undefined;
  }

  return {
    setPercent(percent) {
      const applied = pending.then(() => apply(percent));
      pending = applied.catch(() => {});
      return applied;
    },
    setRoots(pids) {
      const next = new Map<number, number | undefined>();
      const added = new Map<number, number | undefined>();
      try {
        for (const pid of pids) {
          if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
          const start = roots.has(pid) ? roots.get(pid) : rootStart(pid);
          next.set(pid, start);
          if (!roots.has(pid) && enabled && group && start !== undefined && groupOf(pid) !== group)
            added.set(pid, start);
        }
        if (group && appGroup && added.size) adopt(added, group, appGroup);
      } catch (error) {
        if (enabled) onError(String(error));
      }
      roots = next;
    },
    wrapCommand(command, args) {
      return enabled && group ? scopedCommand(group, command, args) : { command, args };
    },
    dispose() {
      disposed = true;
      if (enabled && group) {
        try {
          writeFileSync(`${group}/cpu.max`, 'max 100000');
        } catch (error) {
          if (!vanished(error)) onError(String(error));
        }
      }
      enabled = false;
      if (scope && group) retiredScope = { group, closed: scope.closed };
      scope?.close();
      scope = undefined;
    },
  };
}
