import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { parseProcStat } from '../ipc/process-stats.js';
import { createTaskCgroups, vanished, whileAlive } from './task-cgroups.js';

/** Keeps the processes of each task together, so that no task crowds out the rest. */
export interface TaskGroups {
  /** Moves processes, and what they started, to the group named beside their pid. */
  adopt(roots: ReadonlyMap<number, string>): void;
  dispose(): void;
}

export interface TaskGroupEvents {
  /** The groups can't take in more processes. Those they have stay in them. */
  onStop(reason: string): void;
  /** The system stopped a process of this group to free memory. */
  onOutOfMemory(taskGroup: string): void;
}

// The weight systemd gives its own background.slice. The app and the user's other
// programs have 100, so tasks still get every idle core but never crowd them out.
const TASKS_WEIGHT = 30;

// systemd owns the scope. Its delegated child "tasks" is ours and holds a cgroup for
// each task, which gets an equal share of the CPU. A cgroup with children may not hold
// processes, so the keeper sits next to it. Its blocking read keeps the scope alive
// between tasks and ends with the app.
// Either controller helps without the other: systemd before version 252 passes no CPU
// controller on to users, and some kernels run without memory groups.
// No braces around variables: recent versions of systemd-run expand those themselves.
const startScope = `
scope=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
case "$scope" in */"$1") ;; *) exit 1 ;; esac
mkdir "$scope/keeper" "$scope/tasks"
printf '0\\n' > "$scope/keeper/cgroup.procs"
for group in "$scope" "$scope/tasks"; do
  for controller in cpu memory; do
    { printf '+%s\\n' "$controller" > "$group/cgroup.subtree_control"; } 2>/dev/null || :
  done
done
printf '%s\\n' "$scope/tasks"
IFS= read -r ignored || :
`;

/** Resolves once the scope is ready. `onStop` hears when it ends before `close`. */
async function openScope(onStop: (reason: string) => void) {
  const unit = `parallel-code-tasks-${randomUUID()}.scope`;
  const child = spawn('systemd-run', [
    '--user',
    '--scope',
    '--quiet',
    `--unit=${unit}`,
    '--property=Delegate=cpu memory',
    `--property=CPUWeight=${TASKS_WEIGHT}`,
    '/bin/sh',
    '-eu',
    '-c',
    startScope,
    'parallel-code',
    unit,
  ]);
  let detail = '';
  child.stderr.on('data', (data: Buffer) => {
    detail = (detail + data).slice(-1000);
  });
  const stopped = new Promise<string>((resolve) => {
    child.once('error', (err) => resolve(err.message));
    child.once('close', () => resolve(detail.trim() || 'The task scope closed.'));
  });
  const ready = new Promise<string>((resolve) => {
    createInterface({ input: child.stdout }).once('line', resolve);
  });
  const failed = stopped.then((reason) => {
    throw new Error(`Task groups require a systemd user session and cgroup v2. ${reason}`);
  });
  const timeout = setTimeout(() => child.kill(), 10000);
  const tasks = await Promise.race([ready, failed]).finally(() => clearTimeout(timeout));
  let closing = false;
  const close = () => {
    closing = true;
    child.stdin.end();
  };
  if (!tasks.startsWith('/sys/fs/cgroup/') || !tasks.endsWith(`/${unit}/tasks`)) {
    close();
    throw new Error('Invalid task cgroup path returned by systemd.');
  }
  void stopped.then((reason) => {
    if (!closing) onStop(reason);
  });
  return { tasks, close };
}

// The user manager can own the scope even if our login session cannot move its
// children there. Try it once instead of failing with every task.
async function probe(tasks: string) {
  try {
    await promisify(execFile)(
      '/bin/sh',
      ['-c', 'printf "0\\n" > "$1"', 'parallel-code', `${dirname(tasks)}/keeper/cgroup.procs`],
      { timeout: 5000 },
    );
  } catch {
    throw new Error(
      'Tasks launched by Parallel Code cannot enter the task cgroup. Start Parallel Code from your systemd user session.',
    );
  }
}

function identity(pid: number) {
  return whileAlive(() => parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8')));
}

// A root is a process the app spawned. Its parent tells it apart from an unrelated
// one that got the PID of a root that has just exited.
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
    // The kernel accepts a process that is ending, but leaves it where it was.
    return groupOf(pid) === group;
  } catch (error) {
    if (vanished(error) && identity(pid)?.startTicks !== start) return false;
    throw error;
  }
}

/** A process the app started for a task, whose own cgroup is `group`. */
interface TaskRoot {
  start: number | undefined;
  group: string;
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
function moveTrees(
  roots: ReadonlyMap<number, TaskRoot>,
  appGroups: ReadonlySet<string | undefined>,
) {
  for (const [pid, { start, group }] of roots)
    if (start !== undefined && appGroups.has(groupOf(pid))) move(pid, start, group);
  const groups = new Set(Array.from(roots.values(), ({ group }) => group));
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

export async function openLinuxTaskGroups(events: TaskGroupEvents): Promise<TaskGroups> {
  // A new process starts in the app's cgroup. Electron moves the app to another
  // one while it starts, so keep all that were seen, not only the first.
  const appGroups = new Set([groupOf('self')]);
  const scope = await openScope(events.onStop);
  try {
    await probe(scope.tasks);
    const cgroups = createTaskCgroups(scope.tasks, events.onOutOfMemory);
    return {
      adopt(roots) {
        appGroups.add(groupOf('self'));
        moveTrees(
          new Map(
            Array.from(roots, ([pid, taskGroup]) => [
              pid,
              { start: rootStart(pid), group: cgroups.ensure(taskGroup) },
            ]),
          ),
          appGroups,
        );
      },
      dispose() {
        cgroups.close();
        scope.close();
      },
    };
  } catch (error) {
    scope.close();
    throw error;
  }
}
