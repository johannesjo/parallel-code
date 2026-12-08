import { describe, expect, it } from 'vitest';
import { setStore } from './core';
import { dockerImageOf, dockerMountsWorktreeParent, runsInDocker } from './docker-task';
import type { Task } from './types';

const task = (fields: Partial<Task>) => ({ id: 't', name: 'Task', ...fields }) as Task;

describe('runsInDocker', () => {
  it('follows the task’s own setting, or its coordinator’s for a sub-task', () => {
    setStore('tasks', 'in-docker', task({ id: 'in-docker', dockerMode: true }));
    setStore('tasks', 'on-host', task({ id: 'on-host' }));
    expect(runsInDocker(task({ dockerMode: true }))).toBe(true);
    expect(runsInDocker(task({}))).toBe(false);
    expect(runsInDocker(task({ coordinatedBy: 'in-docker' }))).toBe(true);
    expect(runsInDocker(task({ coordinatedBy: 'on-host' }))).toBe(false);
  });
});

describe('dockerImageOf and dockerMountsWorktreeParent', () => {
  it('give a sub-task its coordinator’s image and mounts', () => {
    setStore('tasks', 'coord', task({ id: 'coord', dockerMode: true, dockerImage: 'img' }));
    expect(dockerImageOf(task({ dockerMode: true, dockerImage: 'own' }))).toBe('own');
    expect(dockerImageOf(task({ dockerImage: 'unused' }))).toBeUndefined();
    expect(dockerImageOf(task({ coordinatedBy: 'coord' }))).toBe('img');
    expect(dockerMountsWorktreeParent(task({ dockerMode: true }))).toBe(false);
    expect(dockerMountsWorktreeParent(task({ dockerMode: true, coordinatorMode: true }))).toBe(
      true,
    );
    expect(dockerMountsWorktreeParent(task({ coordinatedBy: 'coord' }))).toBe(true);
  });
});
