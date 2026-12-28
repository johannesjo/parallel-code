import { isHiddenAgentTaskId } from '../documents/task-id';
import { isTaskTerminalBorrowed } from '../lib/task-terminal-host';
import { isTerminalPaneOnScreen } from '../lib/terminalPaneVisibility';
import { isTileHidden } from '../store/background-tasks';
import { store } from '../store/core';
import { isSoloTaskColumn } from '../store/focused-panel';
import { workspaceCovered } from '../store/project-thread-view';
import { vizSidePanelOpen } from '../store/visualizations';

/**
 * Whether a task's chat can be seen. Every task keeps its chat mounted, most of them
 * covered by the board, a project page or Visualizations, snoozed, left out by the
 * project filter, behind another task, or scrolled out of view.
 * Reactive. `visible` is false behind another agent's tab.
 */
export function isTaskChatOnScreen(taskId: string, visible: boolean): boolean {
  return isTerminalPaneOnScreen({
    focusMode: isSoloTaskColumn(),
    workspaceCovered:
      workspaceCovered() ||
      (store.showVisualizations && !vizSidePanelOpen()) ||
      isTileHidden(taskId),
    activeTaskId: store.activeTaskId,
    taskId,
    viewportVisibility: store.taskViewportVisibility[taskId],
    paneVisible: visible,
    // Project chat and document agents show on the very pages that cover the workspace.
    borrowed: isHiddenAgentTaskId(taskId) || isTaskTerminalBorrowed(taskId),
  });
}
