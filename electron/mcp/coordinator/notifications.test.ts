import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatedTask, CoordinatorState } from '../types.js';
import { CoordinatorNotifications } from './notifications.js';

vi.mock('../../log.js', () => ({ warn: vi.fn() }));

const STAGED = 'mcp_coordinator_notification_staged';
const CLEARED = 'mcp_coordinator_notification_cleared';
const PROMPT_REPORTED = 'mcp_coordinator_prompt_reported';

describe('coordinator notifications', () => {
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

  describe('when the agent reports a submitted prompt', () => {
    /** The batches that the renderer hears the agent was told with this prompt. */
    const toldBy = (prompt: string) => {
      events = [];
      notifications.reportPrompt('parent', 'agent', prompt);
      return events.flatMap((event) => {
        // The outcome only: the prompt's text stays in the main process.
        const { batchIds, ...rest } = event as { channel: string; batchIds?: string[] };
        expect(rest).toEqual({
          channel: PROMPT_REPORTED,
          coordinatorTaskId: 'parent',
          agentId: 'agent',
        });
        return batchIds;
      });
    };
    const stage = (...names: string[]) => {
      for (const name of names) finish(name);
      return { id: lastBatchId(), text: last()?.text ?? '' };
    };

    it.each<[string, (text: string) => string]>([
      ['as it was typed', (text) => text],
      [
        'inside the tags Claude Code adds',
        (text) => `<pasted_content id="1">\n${text}\n</pasted_content>`,
      ],
      ['with words the user added', (text) => `Look: ${text} Then wait.`],
      ['without its last characters', (text) => text.slice(0, -5)],
      ['with other line ends and spaces', (text) => `${text.replace(/\n/g, ' \r\n  ')}\u200b`],
    ])('names the batch when the prompt holds it %s', (_how, sent) => {
      const older = stage('a');
      const { id, text } = stage('b');

      expect(toldBy(sent(text))).toEqual([older.id, id]);
    });

    it.each<[string, (text: string) => string]>([
      ['is something else', () => 'Go on'],
      ['only mentions a task', () => 'Is "a" ready for review?'],
      ['lacks one of its updates', (text) => text.replace(/- "b".*\n/, '')],
      ['holds an update the user changed', (text) => text.replace('"b" ready', '"b" not ready')],
      ['names a branch that starts the same', (text) => text.replace('task/b', 'task/b-2')],
      ['ends within an update', (text) => text.slice(0, text.indexOf('task/b') + 3)],
    ])('does not name the batch when the prompt %s', (_what, sent) => {
      const { id, text } = stage('a', 'b');

      expect(toldBy(sent(text))).not.toContain(id);
    });

    it('names an older batch, but not the newer one that says more', () => {
      const older = stage('a');
      const newer = stage('b');

      expect(toldBy(older.text)).toEqual([older.id]);
      expect(toldBy(newer.text)).toEqual([older.id, newer.id]);
    });

    it('does not take "ready for review" for the exit that followed', () => {
      const older = stage('a');
      finish('a', 'exited');

      expect(toldBy(older.text)).toEqual([older.id]);
    });

    it('also names a batch that was settled in another way, so its copy can go', () => {
      const a = finish('a');
      const { id, text } = { id: lastBatchId(), text: last()?.text ?? '' };
      notifications.suppressPendingNotificationForTask(a);

      expect(toldBy(text)).toEqual([id]);
    });

    it('acknowledges nothing itself, and ignores a task that coordinates nothing', () => {
      const { text } = stage('a');
      toldBy(text);
      expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a']);

      events = [];
      notifications.reportPrompt('other', 'agent', text);
      expect(events).toEqual([]);
    });
  });
});
