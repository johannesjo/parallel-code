import { untrack } from 'solid-js';
import { hoursUntilTomorrowMorning } from '../lib/date';
import {
  bringTaskToFront,
  canSnoozeTaskUntilCi,
  isTaskBackgrounded,
  sendTaskToBack,
  snoozeTask,
  snoozeTaskUntilCi,
} from '../store/background-tasks';
import { snoozeUntilTaskTargets } from '../store/snooze-until-task';
import { collapseTask } from '../store/tasks';
import type { Task } from '../store/types';
import type { MenuAction, MoreMenuItem } from './chat/MoreMenu';
import {
  ActivityIcon,
  CheckIcon,
  ClockIcon,
  GitMergeIcon,
  MinusIcon,
  PlayIcon,
  StopIcon,
  UndoIcon,
} from './icons';
import { openSnoozeUntilTask } from './SnoozeUntilTaskDialog';

function presetLabel(hours: number): string {
  if (hours < 1) return `${hours * 60} minutes`;
  if (hours === 1) return '1 hour';
  if (hours === 168) return '1 week';
  if (hours >= 24) return `${hours / 24} ${hours === 24 ? 'day' : 'days'}`;
  return `${hours} hours`;
}

function snoozeChoices(taskId: string, keepRunning: boolean): MenuAction[] {
  const presets = (hours: number[]) =>
    hours.map((h) => ({
      label: presetLabel(h),
      icon: <ClockIcon size={14} />,
      run: () => void snoozeTask(taskId, h, keepRunning),
    }));
  const tomorrowMorning = {
    label: 'Tomorrow morning',
    title: 'Returns at 9:00 tomorrow.',
    icon: <ClockIcon size={14} />,
    // Computed on click, not render, so a menu left open across midnight still means tomorrow.
    run: () => void snoozeTask(taskId, hoursUntilTomorrowMorning(), keepRunning),
  };
  // Placed after the 8-hour preset, before the day-long ones.
  return keepRunning
    ? [...presets([0.25, 0.5, 1, 2, 4, 8]), tomorrowMorning]
    : [...presets([1, 4, 8]), tomorrowMorning, ...presets([24, 72, 168])];
}

function canStopAgents(task: Task): boolean {
  return !task.coordinatorMode && !task.delegationParent && !task.coordinatedBy;
}

/** Snoozes that keep agents running: until new activity, for a while, or until a task is done. */
function keepRunningChoices(taskId: string, backgrounded: boolean): MenuAction[] {
  const untilActivity = {
    label: 'Until new activity',
    icon: <ActivityIcon size={14} />,
    run: () => sendTaskToBack(taskId),
  };
  // Read once: tracking every task's PR and git state would rebuild the open menu
  // under the pointer on each poll. The picker lists the current tasks.
  const canWait = untrack(() => snoozeUntilTaskTargets(taskId)).length > 0;
  const untilTaskDone = {
    label: 'Until a task is done…',
    icon: <GitMergeIcon size={14} />,
    title: canWait
      ? 'Returns when the task you pick is merged, closed or minimized.'
      : 'No other open task to wait for.',
    disabled: !canWait,
    run: () => openSnoozeUntilTask(taskId),
  };
  return [...(backgrounded ? [] : [untilActivity]), untilTaskDone, ...snoozeChoices(taskId, true)];
}

const minimizeIcon = () => <MinusIcon size={14} />;

/** Ways to set a task aside for later: snoozes, restoring a snoozed task, and minimizing. */
export function laterMenuItems(task: Task): MoreMenuItem[] {
  const backgrounded = isTaskBackgrounded(task.id);
  const stoppable = canStopAgents(task);
  return [
    ...(backgrounded
      ? [
          {
            label: 'Restore to front',
            keywords: 'later unsnooze',
            icon: <UndoIcon size={14} />,
            run: () => bringTaskToFront(task.id),
          },
        ]
      : []),
    ...(canSnoozeTaskUntilCi(task.id)
      ? [
          {
            label: 'Snooze until CI finishes',
            keywords: 'later',
            icon: <CheckIcon size={14} />,
            title: 'Returns when the pull request checks pass or fail.',
            run: () => snoozeTaskUntilCi(task.id),
          },
        ]
      : []),
    {
      label: 'Snooze · keep running',
      keywords: 'later background',
      icon: <PlayIcon size={14} />,
      children: keepRunningChoices(task.id, backgrounded),
    },
    {
      label: 'Snooze · stop agents',
      keywords: 'later pause',
      icon: <StopIcon size={14} />,
      children: snoozeChoices(task.id, false),
      disabled: !stoppable,
      title: stoppable ? undefined : 'Coordinated tasks need to keep their agents running.',
    },
    ...(stoppable
      ? [
          {
            label: 'Minimize (stop agents)',
            keywords: 'later pause hide collapse',
            icon: minimizeIcon(),
            run: () => void collapseTask(task.id),
          },
        ]
      : []),
  ];
}
