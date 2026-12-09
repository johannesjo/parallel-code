import { describe, expect, it } from 'vitest';
import { setStore } from './core';
import {
  dockerImageOf,
  dockerMountsWorktreeParent,
  dockerSubTaskFields,
  runsInDocker,
} from './docker-task';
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

describe('dockerSubTaskFields', () => {
  it('record nothing of a coordinator on the host', () => {
    expect(dockerSubTaskFields(task({}))).toEqual({});
    expect(dockerSubTaskFields(undefined)).toEqual({});
  });

  it('keep a sub-task a Docker task, with its image and mounts, once detached', () => {
    const coordinator = task({
      id: 'lead',
      dockerMode: true,
      dockerImage: 'img',
      dockerSource: 'custom',
    });
    setStore('tasks', 'lead', coordinator);
    const attached = task({ coordinatedBy: 'lead', ...dockerSubTaskFields(coordinator) });
    // What detaching does: the link to the coordinator goes.
    const detached = { ...attached, coordinatedBy: undefined };
    for (const subTask of [attached, detached]) {
      expect(runsInDocker(subTask)).toBe(true);
      expect(dockerImageOf(subTask)).toBe('img');
      expect(dockerMountsWorktreeParent(subTask)).toBe(true);
    }
    expect(detached.dockerSource).toBe('custom');
  });
});
