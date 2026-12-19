import type { ChildProcess } from 'child_process';

/**
 * Who a process the main process started works for. A task's command joins
 * its agent's row when `agentId` is set (a chat's `!` command), else the task's.
 */
export type ProcessOwner =
  | { kind: 'task'; taskId: string; agentId?: string }
  | { kind: 'document-run'; runId: string; documentPath: string };

/** A process whose tree the Resources panel counts toward its owner. */
export interface OwnedRoot {
  pid: number;
  owner: ProcessOwner;
}

const roots = new Map<number, ProcessOwner>();

/** Counts `pid` and its descendants toward `owner` until the returned function is called. */
export function registerOwnedProcess(pid: number, owner: ProcessOwner): () => void {
  roots.set(pid, owner);
  return () => {
    // A reused pid may already belong to a newer registration.
    if (roots.get(pid) === owner) roots.delete(pid);
  };
}

/**
 * Registers `child` for as long as it runs: once it exits its pid may belong to
 * another program. Without an owner (work outside any task) it stays unattributed.
 */
export function trackOwnedProcess<T extends ChildProcess>(
  child: T,
  owner: ProcessOwner | undefined,
): T {
  if (owner && child.pid !== undefined) {
    child.once('exit', registerOwnedProcess(child.pid, owner));
  }
  return child;
}

/** The processes registered right now, for one Resources sample. */
export function getOwnedProcessRoots(): OwnedRoot[] {
  return Array.from(roots, ([pid, owner]) => ({ pid, owner }));
}
