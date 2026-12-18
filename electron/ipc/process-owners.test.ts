import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';
import { describe, expect, it } from 'vitest';
import { getOwnedProcessRoots, registerOwnedProcess, trackOwnedProcess } from './process-owners.js';

const fakeChild = (pid: number | undefined) =>
  Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess;

const task = { kind: 'task', taskId: 't1' } as const;

describe('process owners', () => {
  it('lists a registered process until it is unregistered', () => {
    const unregister = registerOwnedProcess(4100, task);
    expect(getOwnedProcessRoots()).toContainEqual({ pid: 4100, owner: task });
    unregister();
    expect(getOwnedProcessRoots().some((root) => root.pid === 4100)).toBe(false);
  });

  it('drops a tracked child once it exits, since its pid may be reused', () => {
    const child = fakeChild(4200);
    expect(trackOwnedProcess(child, task)).toBe(child);
    expect(getOwnedProcessRoots()).toContainEqual({ pid: 4200, owner: task });
    child.emit('exit', 0, null);
    expect(getOwnedProcessRoots().some((root) => root.pid === 4200)).toBe(false);
  });

  it('keeps a newer registration of a reused pid when the older one ends', () => {
    const unregisterOld = registerOwnedProcess(4300, task);
    const newer = { kind: 'task', taskId: 't2' } as const;
    const unregisterNew = registerOwnedProcess(4300, newer);
    unregisterOld();
    expect(getOwnedProcessRoots()).toContainEqual({ pid: 4300, owner: newer });
    unregisterNew();
  });

  it('ignores a child that never started or has no owner', () => {
    const before = getOwnedProcessRoots().length;
    trackOwnedProcess(fakeChild(undefined), task);
    trackOwnedProcess(fakeChild(4400), undefined);
    expect(getOwnedProcessRoots()).toHaveLength(before);
  });
});
