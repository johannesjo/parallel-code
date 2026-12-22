import { Show, createSignal, type JSX } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { store } from '../store/core';
import { setPendingAction } from '../store/focus';
import { isLandedTaskState } from '../store/landing';
import { uncollapseTask } from '../store/tasks';
import type { Task } from '../store/types';
import { ContextMenu, menuSections, type MoreMenuItem } from './chat/MoreMenu';
import { CloseTaskDialog } from './CloseTaskDialog';
import {
  ArrowRightThinIcon,
  CloseIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  PanelRightIcon,
  SparkleIcon,
  UndoIcon,
} from './icons';
import { taskPrUrl } from './pr-actions';
import { taskLinkedPrUrl } from '../store/task-prs';
import { laterMenuItems } from './task-later-menu';
import { CloudHandoffDialog } from './CloudHandoffDialog';
import { claudeAiActions } from './claude-ai-actions';
import { confirm } from '../lib/dialog';
import { errMessage } from '../lib/log';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { openProjectChat } from '../store/project-chat';
import {
  handOverBlocker,
  handTaskToProjectChat,
  handedToProjectChat,
  takeTaskBack,
} from '../store/project-chat-handover';

interface TaskMenuActions {
  /** Shows the task where it was right-clicked; Finish runs in the task's panel, so it opens it first. */
  open: () => void;
  /** Where the task opens in the board's side panel, moving that panel across. */
  openOnOtherSide?: () => void;
  confirmClose: () => void;
  confirmCloudHandoff: () => void;
}

/** Whether the task has a branch of its own left to finish. */
export function canFinishTask(task: Task): boolean {
  return (
    task.gitIsolation === 'worktree' && !isLandedTaskState(task.landingState) && !task.closingStatus
  );
}

export function canCreateTaskPr(task: Task): boolean {
  return canFinishTask(task) && !taskPrUrl(task);
}

/** Finish and its pull request; both open the task with the dialog requested. */
function finishMenuItems(task: Task, actions: TaskMenuActions): MoreMenuItem[] {
  // Finishing usually ends the task, so the menu pre-checks closing it. Where the Finish
  // dialog cannot (imported worktrees, coordinated tasks), it offers a plain Finish.
  const closeAfter = !task.externalWorktree && !task.delegationParent && !task.coordinatorMode;
  const finish = {
    label: closeAfter ? 'Finish and close' : 'Finish',
    action: closeAfter ? undefined : 'finishTask',
    keywords: 'merge push done complete land',
    title: closeAfter
      ? 'Opens Finish with deleting the branch and worktree after merge checked.'
      : undefined,
    icon: <GitMergeIcon size={14} />,
    run: () => {
      actions.open();
      setPendingAction({ type: 'finish', taskId: task.id, closeAfter });
    },
  };
  // The task's panel runs both, so it opens first; the form lands back in Finish.
  const prItem = (type: 'create-pr' | 'write-pr', label: string, title: string) => ({
    label,
    title,
    action: type === 'create-pr' ? 'createPullRequest' : undefined,
    keywords: 'pr github',
    icon: <GitPullRequestIcon size={14} />,
    run: () => {
      actions.open();
      setPendingAction({ type, taskId: task.id });
    },
  });
  const createPr = [
    prItem(
      'create-pr',
      'Create draft pull request',
      'Pushes, drafts a description and opens a draft PR on GitHub.',
    ),
    prItem('write-pr', 'Write pull request…', 'Write or edit the title and description first.'),
  ];
  return [...(canFinishTask(task) ? [finish] : []), ...(canCreateTaskPr(task) ? createPr : [])];
}

/** Hands the task over once the user agrees, asking first for one that skips permission prompts. */
async function handOver(task: Task): Promise<void> {
  if (
    task.skipPermissions &&
    !(await confirm(
      `“${task.name}” runs without permission prompts. Project chat will be able to send it prompts, and its agent will act on them without asking you.`,
      { title: 'Hand to Project chat?', okLabel: 'Hand over' },
    ))
  )
    return;
  try {
    await handTaskToProjectChat(task.id);
    showNotification('Project chat follows this task now.', {
      action: { label: 'Open Project chat', run: () => openProjectChat(task.projectId) },
    });
  } catch (error) {
    showNotification(`Could not hand the task over: ${errMessage(error)}`, {
      durationMs: NOTIFICATION_ERROR_MS,
    });
  }
}

function takeBack(task: Task): void {
  takeTaskBack(task.id).catch((error: unknown) =>
    showNotification(`Could not take the task back: ${errMessage(error)}`, {
      durationMs: NOTIFICATION_ERROR_MS,
    }),
  );
}

/** Project chat follows up on a handed task as on the ones it started, until it is taken back. */
function projectChatMenuItems(task: Task): MoreMenuItem[] {
  if (handedToProjectChat(task))
    return [
      {
        label: 'Take back from Project chat',
        icon: <UndoIcon size={14} />,
        title: 'Project chat stops following this task; messages it queued for it are dropped.',
        run: () => takeBack(task),
      },
    ];
  if (handOverBlocker(task)) return [];
  return [
    {
      label: 'Hand to Project chat',
      icon: <SparkleIcon size={14} />,
      title:
        'Project chat follows up on it as on the tasks it started: it gets reports on it and may send it prompts.',
      run: () => void handOver(task),
    },
  ];
}

/** Ways to open the task from where its menu was opened. */
function openItems(actions: TaskMenuActions): MoreMenuItem[] {
  const otherSide = actions.openOnOtherSide;
  return [
    { label: 'Open', icon: <ArrowRightThinIcon size={14} />, run: actions.open },
    // Moving the panel lives here rather than on the panel, which rarely needs it.
    ...(otherSide
      ? [
          {
            label: `Open on the ${store.boardSidePanelLeft ? 'right' : 'left'}`,
            icon: (
              <PanelRightIcon
                size={14}
                style={{ transform: store.boardSidePanelLeft ? undefined : 'scaleX(-1)' }}
              />
            ),
            run: otherSide,
          },
        ]
      : []),
  ];
}

/** What a task's menu offers below `opens`; the command palette lists it for the task on screen. */
export function taskMenuItems(
  task: Task,
  actions: TaskMenuActions,
  opens: MoreMenuItem[] = [],
): MoreMenuItem[] {
  // The PR the card links, which may be one in a nested repository.
  const prUrl = taskLinkedPrUrl(task);
  const first: MoreMenuItem[] = [
    ...opens,
    ...(prUrl
      ? [
          {
            label: 'Open PR in browser',
            keywords: 'pull request github',
            icon: <ExternalLinkIcon size={14} />,
            run: () => void invoke(IPC.ShellOpenExternal, { url: prUrl }),
          },
        ]
      : []),
  ];
  // A closing task is on its way out; setting it aside would race the teardown.
  if (task.closingStatus) return first;
  // Snoozing a minimized task means nothing: its agents are already stopped.
  const setAside: MoreMenuItem[] = task.collapsed
    ? [
        {
          label: 'Restore (start agents)',
          icon: <UndoIcon size={14} />,
          run: () => uncollapseTask(task.id, { activate: false }),
        },
      ]
    : laterMenuItems(task);
  return menuSections(
    first,
    [
      ...claudeAiActions(task, actions, 'task').map((action) => ({
        ...action,
        icon: action.icon(),
      })),
      ...projectChatMenuItems(task),
    ],
    setAside,
    finishMenuItems(task, actions),
    // Apart from the rest: it leads to deleting the worktree.
    [
      {
        label: 'Close',
        action: 'closeTask',
        icon: <CloseIcon size={14} />,
        run: actions.confirmClose,
      },
    ],
  );
}

const stop = (event: Event) => event.stopPropagation();

/** Where a right-click opened the menu; a keyboard-opened one reports 0,0, so use the element. */
function menuPoint(event: MouseEvent): { x: number; y: number } {
  if (event.clientX || event.clientY) return { x: event.clientX, y: event.clientY };
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: rect.left, y: rect.bottom };
}

/**
 * The right-click menu every task row and card shares: open, PR link, set-aside
 * actions, Finish and Close. `open` shows the task the way a click on the row does.
 */
export function createTaskContextMenu(options: {
  task: () => Task;
  open: () => void;
  openOnOtherSide?: () => void;
}): { onContextMenu: (event: MouseEvent) => void; Menu: () => JSX.Element } {
  const [at, setAt] = createSignal<{ x: number; y: number }>();
  // Outlives the menu, which closes as soon as Close is picked.
  // shortcut: the row hosts the dialog, so it vanishes if the row unmounts (a tray entry
  // resolving, a card changing lane) — an app-level close-dialog host if that bites.
  const [confirmingClose, setConfirmingClose] = createSignal(false);
  const [confirmingCloud, setConfirmingCloud] = createSignal(false);
  const actions = {
    open: options.open,
    openOnOtherSide: options.openOnOtherSide,
    confirmClose: () => setConfirmingClose(true),
    confirmCloudHandoff: () => setConfirmingCloud(true),
  };
  return {
    onContextMenu: (event) => {
      event.preventDefault();
      setAt(menuPoint(event));
    },
    // Solid forwards delegated events from portals to the DOM around them, so the
    // wrapper keeps menu and dialog clicks and keys from also activating the row.
    Menu: () => (
      <div style={{ display: 'contents' }} onClick={stop} onKeyDown={stop} onContextMenu={stop}>
        <Show when={at()}>
          {(point) => (
            <ContextMenu
              items={taskMenuItems(options.task(), actions, openItems(actions))}
              at={point()}
              label={`Task ${options.task().name}`}
              onClose={() => setAt(undefined)}
            />
          )}
        </Show>
        <CloseTaskDialog
          open={confirmingClose()}
          task={options.task()}
          onDone={() => setConfirmingClose(false)}
        />
        <CloudHandoffDialog
          open={confirmingCloud()}
          task={options.task()}
          showTask={options.open}
          onDone={() => setConfirmingCloud(false)}
        />
      </div>
    ),
  };
}
