import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatedTask, CoordinatorState } from '../types.js';
import { CoordinatorNotifications } from './notifications.js';

vi.mock('../../log.js', () => ({ warn: vi.fn() }));

const STAGED = 'mcp_coordinator_notification_staged';
const CLEARED = 'mcp_coordinator_notification_cleared';

describe('acknowledging a batch that a newer one replaced', () => {
  let tasks: Map<string, CoordinatedTask>;
  let coordinator: CoordinatorState;
  let waits: number;
  let events: { channel: string; batchId?: string; notificationIds?: string[]; text?: string }[];
  let notifications: CoordinatorNotifications;

  const finish = (name: string, state: 'idle' | 'exited' = 'idle') => {
    const task =
      tasks.get(name) ??
      ({
        id: name,
        name,
        branchName: `task/${name}`,
        coordinatorTaskId: 'parent',
        assignedPromptDelivered: true,
      } as CoordinatedTask);
    tasks.set(name, task);
    notifications.maybeQueueReviewNotification(task, state, state === 'exited' ? 0 : null);
    return task;
  };
  const last = () => events[events.length - 1];
  const lastBatchId = () => last()?.batchId ?? '';

  beforeEach(() => {
    vi.useFakeTimers();
    tasks = new Map();
    events = [];
    waits = 0;
    coordinator = {
      taskId: 'parent',
      pendingNotifications: [],
      stagedBatches: new Map(),
      ackedBatchIds: [],
      restageTimer: null,
    } as unknown as CoordinatorState;
    notifications = new CoordinatorNotifications({
      coordinators: new Map([['parent', coordinator]]),
      tasks,
      activeSignalWaitCount: () => waits,
      suppressPromptEchoIdleIfNeeded: () => false,
      notifyRenderer: (channel, data) => events.push({ channel, ...(data as object) }),
    });
  });

  afterEach(() => vi.useRealTimers());

  it('stages only what the acknowledged batch did not say', () => {
    const a = finish('a');
    const first = lastBatchId();
    const b = finish('b');
    events = [];

    notifications.ackNotification('parent', first);

    expect(events).toHaveLength(1);
    expect(last()).toMatchObject({ channel: STAGED, text: expect.stringContaining('"b"') });
    expect(last()?.text).not.toContain('"a"');
    expect(a.reviewNotificationQueued).toBe(false);
    expect(b.reviewNotificationQueued).toBe(true);
  });

  it('still reports an exit the acknowledged batch did not know about', () => {
    const a = finish('a');
    const first = lastBatchId();
    finish('a', 'exited');

    notifications.ackNotification('parent', first);

    expect(last()).toMatchObject({
      channel: STAGED,
      text: expect.stringContaining('"a" terminated (exit 0)'),
    });
    expect(a.reviewNotificationQueued).toBe(true);
  });

  it('clears a newer batch that has nothing new to say', () => {
    const a = finish('a');
    finish('b');
    const both = lastBatchId();
    notifications.suppressPendingNotificationForTask(a);

    notifications.ackNotification('parent', both);

    expect(last()?.channel).toBe(CLEARED);
    expect(coordinator.pendingNotifications).toEqual([]);
    expect(coordinator.restageTimer).toBeNull();
  });

  it('does not repeat a batch acknowledged after a signal wait cleared it', () => {
    finish('a');
    const first = lastBatchId();
    waits = 1;
    notifications.clearStagedNotificationForCoordinator(coordinator);
    finish('b');

    notifications.ackNotification('parent', first);

    expect(last()?.channel).toBe(CLEARED);
    expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['b']);
  });

  it('still knows a batch after its unchanged updates were staged again for a day', () => {
    finish('a');
    const first = lastBatchId();
    vi.advanceTimersByTime(24 * 60 * 60_000);
    finish('b');
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);

    notifications.ackNotification('parent', first);

    expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['b']);
    expect(last()?.text).not.toContain('"a"');
  });

  it('remembers a bounded number of batches while nothing is acknowledged', () => {
    for (let i = 0; i < 200; i++) finish(`child-${i}`);

    expect(coordinator.stagedBatches.size).toBeLessThanOrEqual(64);
    notifications.ackNotification('parent', lastBatchId());
    expect(coordinator.stagedBatches.size).toBe(0);
  });
});
