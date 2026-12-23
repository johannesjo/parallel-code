import { createRoot } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearShownDesktopNotificationsForTask,
  clearPendingNotification,
  rememberShownDesktopNotifications,
  reconcilePendingNotification,
  shouldQueueDesktopNotification,
  shouldShowDesktopNotification,
  shouldShowDesktopNotificationForTask,
  startDesktopNotificationWatcher,
  type NotificationType,
} from './desktopNotifications';
import { setStore } from './core';
import { markProjectChatRendered } from './project-chat-send';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { Task } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reconcilePendingNotification', () => {
  it('drops a queued notification when the task recovers before flush', () => {
    const pending = new Map<string, NotificationType>([['task-1', 'error']]);

    const result = reconcilePendingNotification(pending, 'task-1', 'error', 'active');

    expect(result).toBeNull();
    expect(pending.has('task-1')).toBe(false);
  });

  it('keeps scheduling real error transitions', () => {
    const pending = new Map<string, NotificationType>();

    const result = reconcilePendingNotification(pending, 'task-1', 'active', 'error');

    expect(result).toBe('error');
  });

  it('does not notify during initial population', () => {
    const pending = new Map<string, NotificationType>();

    const result = reconcilePendingNotification(pending, 'task-1', undefined, 'error');

    expect(result).toBeNull();
    expect(pending.has('task-1')).toBe(false);
  });

  it('drops queued notifications for removed tasks', () => {
    const pending = new Map<string, NotificationType>([['task-1', 'error']]);

    clearPendingNotification(pending, 'task-1');

    expect(pending.has('task-1')).toBe(false);
  });
});

describe('shouldShowDesktopNotification', () => {
  it('keeps generic notifications for standalone tasks', () => {
    expect(shouldShowDesktopNotification('ready', undefined)).toBe(true);
    expect(shouldShowDesktopNotification('error', undefined)).toBe(true);
    expect(shouldShowDesktopNotification('needs_input', undefined)).toBe(true);
  });

  it('suppresses generic review and error notifications for coordinated subtasks', () => {
    expect(shouldShowDesktopNotification('ready', 'coordinator-task')).toBe(false);
    expect(shouldShowDesktopNotification('error', 'coordinator-task')).toBe(false);
  });

  it('keeps input-needed notifications for coordinated subtasks', () => {
    expect(shouldShowDesktopNotification('needs_input', 'coordinator-task')).toBe(true);
  });
});

describe('shouldShowDesktopNotificationForTask', () => {
  it('keeps ready notifications for normal tasks', () => {
    expect(
      shouldShowDesktopNotificationForTask(
        'ready',
        'task-1',
        {
          'task-1': { projectId: 'p', agentIds: ['agent-1'], shellAgentIds: [] },
        },
        {
          'agent-1': { status: 'exited' },
        },
      ),
    ).toBe(true);
  });

  it('suppresses coordinator ready notifications while a coordinated child has a running agent', () => {
    expect(
      shouldShowDesktopNotificationForTask(
        'ready',
        'coordinator-1',
        {
          'coordinator-1': { projectId: 'p', agentIds: ['coordinator-agent'], shellAgentIds: [] },
          'child-1': {
            projectId: 'p',
            coordinatedBy: 'coordinator-1',
            agentIds: ['child-agent'],
            shellAgentIds: [],
          },
        },
        {
          'coordinator-agent': { status: 'running' },
          'child-agent': { status: 'running' },
        },
      ),
    ).toBe(false);
  });

  it('allows coordinator ready notifications after coordinated child agents have exited', () => {
    expect(
      shouldShowDesktopNotificationForTask(
        'ready',
        'coordinator-1',
        {
          'coordinator-1': { projectId: 'p', agentIds: ['coordinator-agent'], shellAgentIds: [] },
          'child-1': {
            projectId: 'p',
            coordinatedBy: 'coordinator-1',
            agentIds: ['child-agent'],
            shellAgentIds: [],
          },
        },
        {
          'coordinator-agent': { status: 'running' },
          'child-agent': { status: 'exited' },
        },
      ),
    ).toBe(true);
  });
});

describe('shouldShowDesktopNotificationForTask for tasks Project chat follows', () => {
  const CHAT = kanbanAgentTaskId('proj');
  const tasks = {
    [CHAT]: { projectId: 'proj', agentIds: ['chat-agent'], shellAgentIds: [] },
    created: { projectId: 'proj', createdByTaskId: CHAT, agentIds: ['a1'], shellAgentIds: [] },
    handed: { projectId: 'proj', handedToTaskId: CHAT, agentIds: ['a2'], shellAgentIds: [] },
    mine: { projectId: 'proj', agentIds: ['a3'], shellAgentIds: [] },
  };
  let chatStatus: 'running' | 'exited' = 'running';
  let unmount: (() => void) | undefined;

  function setProject(autoSendReports?: false): void {
    setStore('projects', [
      { id: 'proj', name: 'Acme', path: '/repo', color: '#fff', projectChat: { autoSendReports } },
    ]);
  }
  function shown(
    taskId: string,
    taskMap: Parameters<typeof shouldShowDesktopNotificationForTask>[2] = tasks,
  ): Record<NotificationType, boolean> {
    const agents = { 'chat-agent': { status: chatStatus } };
    const show = (type: NotificationType) =>
      shouldShowDesktopNotificationForTask(type, taskId, taskMap, agents);
    return { ready: show('ready'), needs_input: show('needs_input'), error: show('error') };
  }
  const all = { ready: true, needs_input: true, error: true };

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    chatStatus = 'running';
    setStore('projects', []);
    setStore('tasks', reconcile({}));
  });

  it.each(['created', 'handed'])(
    'leaves only the error of a %s task to Project chat while it receives its reports',
    (taskId) => {
      setProject();
      unmount = markProjectChatRendered('proj');
      expect(shown(taskId)).toEqual({ ready: true, needs_input: true, error: false });
    },
  );

  it('pings once for finished work: its Finish request says when it can be merged', () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const finishRequest = {
      headSha: 'abc1234',
      requestedAt: 2_000,
      closes: [],
      followUps: [],
      userApproved: false,
    };
    setProject();
    unmount = markProjectChatRendered('proj');
    setStore('tasks', 'created', {
      ...tasks.created,
      id: 'created',
      lastInputAt: at(1_000),
      finishRequest,
    } as unknown as Task);
    expect(shown('created')).toEqual({ ready: false, needs_input: true, error: false });

    // The request was for an earlier turn, which it told the user of.
    setStore('tasks', 'created', 'lastInputAt', at(3_000));
    expect(shown('created').ready).toBe(true);

    // Verify has not run, so the request stays silent until the user opens Finish.
    setStore('tasks', 'created', 'lastInputAt', at(1_000));
    setStore('projects', 0, 'verifyCommand', 'npm test');
    expect(shown('created').ready).toBe(true);
  });

  it('shows what Project chat itself asks, not that it replied', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    expect(shown(CHAT)).toEqual({ ready: false, needs_input: true, error: false });
  });

  it.each(['created', 'handed'])(
    'shows all for a %s task with Send task reports automatically off',
    (taskId) => {
      setProject(false);
      unmount = markProjectChatRendered('proj');
      expect(shown(taskId)).toEqual(all);
    },
  );

  it.each(['created', 'handed'])(
    'shows all for a %s task while Project chat is not mounted',
    (taskId) => {
      setProject();
      expect(shown(taskId)).toEqual(all);
    },
  );

  it.each(['created', 'handed'])(
    'shows all for a %s task while Project chat has exited',
    (taskId) => {
      setProject();
      unmount = markProjectChatRendered('proj');
      chatStatus = 'exited';
      expect(shown(taskId)).toEqual(all);
    },
  );

  it('shows all for a followed task while Project chat is paused', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    const paused = { ...tasks, [CHAT]: { ...tasks[CHAT], delegationPaused: true } };
    expect(shown('created', paused)).toEqual(all);
  });

  it('shows all for a followed task while its report waits behind messages the user paused', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    const at = '2026-12-08T10:00:00.000Z';
    setStore('projects', 0, 'projectChatOutbox', [
      { id: '1', kind: 'phone', text: 'Dark mode', held: true, createdAt: at },
    ]);
    expect(shown('created')).toEqual(all);
  });

  it('shows all for a followed task being closed, which Project chat no longer hears of', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    const closing = { ...tasks, created: { ...tasks.created, closingStatus: 'closing' as const } };
    expect(shown('created', closing)).toEqual(all);
  });

  it('shows all for a followed task when the Project chat task is gone', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    const { [CHAT]: _chat, ...withoutChat } = tasks;
    expect(shown('created', withoutChat)).toEqual(all);
  });

  it('shows all for a task Project chat does not follow', () => {
    setProject();
    unmount = markProjectChatRendered('proj');
    expect(shown('mine')).toEqual(all);
  });
});

describe('desktop notification dedupe', () => {
  it('does not queue a notification already shown while unfocused', () => {
    const shown = new Set<string>();
    rememberShownDesktopNotifications(shown, [['task-1', 'ready']]);

    expect(
      shouldQueueDesktopNotification(
        'ready',
        'task-1',
        { 'task-1': { projectId: 'p', agentIds: [], shellAgentIds: [] } },
        {},
        shown,
      ),
    ).toBe(false);
  });

  it('still queues a different notification type for the same task', () => {
    const shown = new Set<string>();
    rememberShownDesktopNotifications(shown, [['task-1', 'ready']]);

    expect(
      shouldQueueDesktopNotification(
        'needs_input',
        'task-1',
        { 'task-1': { projectId: 'p', agentIds: [], shellAgentIds: [] } },
        {},
        shown,
      ),
    ).toBe(true);
  });

  it('can reset dedupe state when the task is removed or the window regains focus', () => {
    const shown = new Set<string>();
    rememberShownDesktopNotifications(shown, [
      ['task-1', 'ready'],
      ['task-1', 'needs_input'],
    ]);

    clearShownDesktopNotificationsForTask(shown, 'task-1');

    expect(
      shouldQueueDesktopNotification(
        'ready',
        'task-1',
        { 'task-1': { projectId: 'p', agentIds: [], shellAgentIds: [] } },
        {},
        shown,
      ),
    ).toBe(true);
    expect(
      shouldQueueDesktopNotification(
        'needs_input',
        'task-1',
        { 'task-1': { projectId: 'p', agentIds: [], shellAgentIds: [] } },
        {},
        shown,
      ),
    ).toBe(true);
  });
});

describe('startDesktopNotificationWatcher', () => {
  it('replaces an existing watcher instead of stacking duplicate listeners', () => {
    const offClickFirst = vi.fn();
    const offClickSecond = vi.fn();
    const offFailFirst = vi.fn();
    const offFailSecond = vi.fn();
    const on = vi
      .fn()
      .mockReturnValueOnce(offClickFirst) // first watcher: NotificationClicked
      .mockReturnValueOnce(offFailFirst) // first watcher: NotificationFailed
      .mockReturnValueOnce(offClickSecond) // second watcher: NotificationClicked
      .mockReturnValueOnce(offFailSecond); // second watcher: NotificationFailed
    vi.stubGlobal('window', {
      electron: {
        ipcRenderer: {
          on,
        },
      },
    });

    createRoot((dispose) => {
      const stopFirst = startDesktopNotificationWatcher(() => false);
      // First watcher's listeners should not be cleaned up yet
      expect(offClickFirst).not.toHaveBeenCalled();
      expect(offFailFirst).not.toHaveBeenCalled();

      const stopSecond = startDesktopNotificationWatcher(() => false);
      // Starting a second watcher should clean up the first watcher's listeners
      expect(offClickFirst).toHaveBeenCalledTimes(1);
      expect(offFailFirst).toHaveBeenCalledTimes(1);
      expect(offClickSecond).not.toHaveBeenCalled();
      expect(offFailSecond).not.toHaveBeenCalled();

      stopFirst();
      expect(offClickFirst).toHaveBeenCalledTimes(1);
      expect(offFailFirst).toHaveBeenCalledTimes(1);

      stopSecond();
      expect(offClickSecond).toHaveBeenCalledTimes(1);
      expect(offFailSecond).toHaveBeenCalledTimes(1);

      dispose();
    });
  });
});
