import { GH_LOGIN_COMMAND } from '../../electron/shared/gh-login';
import { closeShownDialogs } from '../lib/dialog-stack';
import { openBesideBoard } from './board-side-panel';
import { store } from './core';
import { runsInDocker } from './docker-task';
import { setTaskFocusedPanel, shellPanelId } from './focused-panel';
import { setActiveTask, toggleNewTaskPanel } from './navigation';
import { setOpenDraftAside } from './task-creation';
import { spawnShellForTask } from './tasks';
import { createTerminal } from './terminals';
import { toggleVisualizations } from './visualizations';

/**
 * Runs `gh auth login` in a terminal the user then sees: among the task's own
 * shells when a task needs it, else in a terminal of its own.
 */
export function logInToGitHub(taskId?: string): void {
  const task = taskId ? store.tasks[taskId] : undefined;
  // The app runs gh on this computer; a container's shell would log in only the container.
  const ownShell = task && !task.collapsed && !runsInDocker(task);
  const open = () => {
    if (ownShell) openLoginShell(task.id);
    else createTerminal({ name: 'GitHub login', command: GH_LOGIN_COMMAND });
  };
  // The view covers everything, and the terminal with it.
  toggleVisualizations(false);
  // Also when a page covers the board: the page closes, and the terminal opens beside the board.
  if (store.boardView) openBesideBoard(open);
  else {
    // Focus mode shows a draft in place of the terminal, so it steps aside as beside the board.
    if (store.focusMode && store.showNewTaskPanel) {
      setOpenDraftAside();
      toggleNewTaskPanel(false);
    }
    open();
  }
  // Last: a dialog of the task just shown was hidden with it until now.
  closeShownDialogs();
}

function openLoginShell(taskId: string): void {
  setActiveTask(taskId);
  const shellId = spawnShellForTask(taskId, GH_LOGIN_COMMAND);
  setTaskFocusedPanel(taskId, shellPanelId(store.tasks[taskId].shellAgentIds.indexOf(shellId)));
}
