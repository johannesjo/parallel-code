import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from 'solid-js';
import { topDialog } from '../lib/dialog-stack';
import { mod } from '../lib/platform';
import { createProjectFilterTransition } from '../lib/projectFilterTransition';
import { withViewTransitionOffBoard } from '../store/project-pages';
import { codeProjects } from '../store/projects';
import { computeNeedsYou, needsYouByProject } from '../store/sidebar-attention';
import { computeSidebarTree, draggableTaskOrder, groupSize } from '../store/sidebar-tree';
import {
  clearSidebarRow,
  focusSidebar,
  foldSidebarRow,
  getPanelUserSize,
  getTaskFocusedPanel,
  leaveSidebar,
  navigateRow,
  registerFocusFn,
  reorderTaskVisually,
  setActiveTask,
  setPanelUserSize,
  setRestingTasksShown,
  setSidebarHidesIdleProjects,
  setTaskFocusedPanel,
  setTaskProjectFilter,
  store,
  toggleNewTaskPanel,
  uncollapseTask,
  unfocusSidebar,
  unregisterFocusFn,
} from '../store/store';
import { taskProjectFilter } from '../store/task-project-filter';
import { AttentionTray } from './AttentionTray';
import { MoreMenu } from './chat/MoreMenu';
import { DocumentIcon, EyeClosedIcon, FolderIcon, PlusLargeIcon } from './icons';
import { IconButton } from './IconButton';
import { createProjectActions } from './project-actions';
import { SidebarDocuments, pickAndOpenDocument } from './SidebarDocuments';
import { SidebarFold } from './SidebarFold';
import { SidebarFooter } from './SidebarFooter';
import { SidebarProjectRow, projectRowId, projectTasksId } from './SidebarProjectRow';
import { MinimizedTaskEntry, TaskEntry, taskRowId, type TaskDrag } from './SidebarTaskRows';
import './sidebar.css';

const DRAG_THRESHOLD = 5;
const TYPING_PAUSE_MS = 1000;
const SIDEBAR_DEFAULT_WIDTH = 240;
const SIDEBAR_MIN_WIDTH = 160;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_SIZE_KEY = 'sidebar:width';

const ADD_LABEL = 'Add a project or open a document';
const HIDE_IDLE_LABEL = 'Hide projects with no task and no Project chat';

/** `2 snoozed`, `1 minimized` or `3 snoozed and minimized`. */
function restingLabel(taskIds: readonly string[]): string {
  const minimized = taskIds.filter((id) => store.tasks[id]?.collapsed).length;
  const kinds = [minimized < taskIds.length && 'snoozed', minimized > 0 && 'minimized'];
  return `${taskIds.length} ${kinds.filter(Boolean).join(' and ')}`;
}

export function Sidebar() {
  const actions = createProjectActions();
  const [dragFromIndex, setDragFromIndex] = createSignal<number | null>(null);
  const [dragFromTaskId, setDragFromTaskId] = createSignal<string | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = createSignal<number | null>(null);
  const [resizing, setResizing] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  let sidebarRef!: HTMLDivElement;
  let taskListRef: HTMLDivElement | undefined;
  createProjectFilterTransition(taskProjectFilter, () => taskListRef);

  const sidebarWidth = () => getPanelUserSize(SIDEBAR_SIZE_KEY) ?? SIDEBAR_DEFAULT_WIDTH;

  const tree = createMemo(() => computeSidebarTree());
  const treeProjects = createMemo(() => tree().projects.map(({ project }) => project));
  const tasksOf = (projectId: string) =>
    tree().projects.find(({ project }) => project.id === projectId)?.tasks ?? {
      active: [],
      resting: [],
    };
  const waitingByProject = createMemo(() => needsYouByProject(computeNeedsYou()));
  const projectsHeading = () => {
    const total = codeProjects().length;
    if (taskProjectFilter()) return `1 of ${total} projects`;
    const hidden = tree().hiddenIdle;
    return hidden > 0 ? `${total - hidden} of ${total} projects` : 'Projects';
  };

  // A row's place among the ones that drag, so drag signals, drop indicators and
  // data-task-index count alike.
  const draggableTasks = createMemo(() => draggableTaskOrder(tree()));
  const taskIndexById = createMemo(
    () => new Map(draggableTasks().map((taskId, index) => [taskId, index])),
  );
  const drag: TaskDrag = {
    indexOf: (taskId) => taskIndexById().get(taskId) ?? -1,
    count: () => draggableTasks().length,
    from: dragFromIndex,
    target: dropTargetIndex,
  };

  function handleResizeMouseDown(e: MouseEvent) {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startWidth = sidebarWidth();

    function onMove(ev: MouseEvent) {
      const newWidth = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, startWidth + ev.clientX - startX),
      );
      setPanelUserSize(SIDEBAR_SIZE_KEY, newWidth);
    }

    function onUp() {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  onMount(() => {
    const freshnessTimer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    onCleanup(() => clearInterval(freshnessTimer));

    const el = taskListRef;
    if (el) {
      const handler = (e: MouseEvent) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>('[data-task-index]');
        if (!target) return;
        const index = Number(target.dataset.taskIndex);
        const taskId = draggableTasks()[index];
        if (taskId !== undefined) handleTaskMouseDown(e, taskId, index);
      };
      el.addEventListener('mousedown', handler);
      onCleanup(() => el.removeEventListener('mousedown', handler));
    }
    registerFocusFn('sidebar', () => taskListRef?.focus());
    document.addEventListener('focusin', followKeyboard);
    onCleanup(() => {
      unregisterFocusFn('sidebar');
      document.removeEventListener('focusin', followKeyboard);
      leaveSidebar(sidebarRef);
    });
  });

  createEffect(() => {
    if (store.sidebarFocused) {
      taskListRef?.focus();
    }
  });

  /** Element id of the row with the ring. The DOM focus itself stays on the list. */
  const focusedRowId = () => {
    if (!store.sidebarFocused) return undefined;
    if (store.sidebarFocusedProjectId) return projectRowId(store.sidebarFocusedProjectId);
    return store.sidebarFocusedTaskId ? taskRowId(store.sidebarFocusedTaskId) : undefined;
  };

  let lastTypedAt = -Infinity;

  /** A click leaves the keyboard on the list, so text meant for the task can end up here.
   *  A space in it must not open the task: the rest would answer what the agent asks. */
  function isTypedText(e: KeyboardEvent): boolean {
    if (e.key.length !== 1) return false;
    const typed = e.key !== ' ' || e.timeStamp - lastTypedAt < TYPING_PAUSE_MS;
    if (typed) lastTypedAt = e.timeStamp;
    return typed;
  }

  /** Keeps the ring where the keyboard is, however it got there: the pane shortcuts
   *  mark a row in the store, while Tab and clicks only move the DOM focus. */
  function followKeyboard(e: FocusEvent): void {
    const target = e.target;
    if (!(target instanceof Element)) return;
    // focus() also runs inside effects, which must not depend on what is read here.
    untrack(() => {
      if (target === taskListRef) {
        // A press on the list's empty space gives it focus too, but marks no row.
        if (!focusedRowId() && target.matches(':focus-visible')) focusSidebar();
        return;
      }
      // A menu or dialog hands the keyboard back when it closes.
      if (!store.sidebarFocused || target.closest('[role="menu"], [role="dialog"]')) return;
      if (sidebarRef.contains(target)) clearSidebarRow();
      else unfocusSidebar();
    });
  }

  // Scroll the active task into view when it changes
  createEffect(() => {
    const activeId = store.activeTaskId;
    if (!activeId || !taskListRef || !taskIndexById().has(activeId)) return;
    document
      .getElementById(taskRowId(activeId))
      ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });

  createEffect(() => {
    const focusedId = store.sidebarFocusedTaskId;
    // Read so that a row which moves is followed.
    taskIndexById();
    if (!focusedId) return;
    document
      .getElementById(taskRowId(focusedId))
      ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });

  createEffect(() => {
    const projectId = store.sidebarFocusedProjectId;
    if (!projectId) return;
    requestAnimationFrame(() => {
      document
        .getElementById(projectRowId(projectId))
        ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
  });

  function computeDropIndex(clientY: number, fromIdx: number): number {
    if (!taskListRef) return fromIdx;
    const items = taskListRef.querySelectorAll<HTMLElement>('[data-task-index]');
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) return i;
    }
    return items.length;
  }

  function handleTaskMouseDown(e: MouseEvent, taskId: string, visibleIndex: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    function onMove(ev: MouseEvent) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;

      if (!dragging) {
        dragging = true;
        setDragFromIndex(visibleIndex);
        setDragFromTaskId(taskId);
        document.body.classList.add('dragging-task');
      }

      setDropTargetIndex(computeDropIndex(ev.clientY, visibleIndex));
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);

      if (dragging) {
        document.body.classList.remove('dragging-task');
        const from = dragFromIndex();
        const to = dropTargetIndex();
        const fromTaskId = dragFromTaskId();
        setDragFromIndex(null);
        setDragFromTaskId(null);
        setDropTargetIndex(null);

        if (from !== null && to !== null && from !== to && fromTaskId !== null) {
          const adjustedTo = to > from ? to - 1 : to;
          reorderTaskVisually(draggableTasks(), fromTaskId, adjustedTo);
        }
      } else {
        setActiveTask(taskId);
        focusSidebar();
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  /** Enter or Space on the row with the ring does what a click on it does. */
  function openFocusedRow(): void {
    const projectId = store.sidebarFocusedProjectId;
    if (projectId) {
      const project = store.projects.find((p) => p.id === projectId);
      const row = document.getElementById(projectRowId(projectId));
      if (project) actions.open(project, undefined, row);
      return;
    }
    const taskId = store.sidebarFocusedTaskId;
    if (!taskId) return;
    if (store.tasks[taskId]?.collapsed) {
      uncollapseTask(taskId);
      setActiveTask(taskId);
      return;
    }
    setActiveTask(taskId);
    unfocusSidebar();
    setTaskFocusedPanel(taskId, getTaskFocusedPanel(taskId));
  }

  function onListKeyDown(e: KeyboardEvent): void {
    // Buttons in the list keep their keys, the pane shortcuts add a modifier.
    if (e.target !== e.currentTarget) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (isTypedText(e) || e.shiftKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (store.sidebarFocused) navigateRow(e.key === 'ArrowUp' ? 'up' : 'down');
      else focusSidebar();
    } else if (!store.sidebarFocused) return;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (foldSidebarRow(e.key === 'ArrowLeft' ? 'left' : 'right')) e.preventDefault();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFocusedRow();
    }
  }

  return (
    <div
      ref={sidebarRef}
      class="sidebar-shell"
      style={{
        width: `${sidebarWidth()}px`,
        'min-width': `${SIDEBAR_MIN_WIDTH}px`,
        'max-width': `${SIDEBAR_MAX_WIDTH}px`,
        display: 'flex',
        'flex-shrink': '0',
        'user-select': resizing() ? 'none' : undefined,
      }}
    >
      <div class="sidebar-panel">
        <Show
          when={codeProjects().length > 0}
          fallback={
            <button
              type="button"
              class="sidebar-new-task"
              title="Pick the folder of a project to work on"
              onClick={() => void actions.addProject()}
            >
              <span class="sidebar-lane">
                <FolderIcon size={14} />
              </span>
              Add project
            </button>
          }
        >
          <button
            type="button"
            class="sidebar-new-task"
            title={`New task (${mod}+N)`}
            onClick={() => withViewTransitionOffBoard(() => toggleNewTaskPanel(true))}
          >
            <span class="sidebar-lane">
              <PlusLargeIcon size={14} />
            </span>
            New task
          </button>
        </Show>

        <div class="sidebar-projects-header">
          <h2>{projectsHeading()}</h2>
          <Show when={taskProjectFilter()}>
            <button
              type="button"
              class="sidebar-text-btn"
              title="Show the tasks of all projects"
              onClick={() => setTaskProjectFilter(null)}
            >
              Show all
            </button>
          </Show>
          <Show when={codeProjects().length > 0}>
            <IconButton
              icon={<EyeClosedIcon size={14} />}
              onClick={() => setSidebarHidesIdleProjects(!store.sidebarHidesIdleProjects)}
              title={HIDE_IDLE_LABEL}
              pressed={store.sidebarHidesIdleProjects}
              size="sm"
            />
          </Show>
          <Show
            when={store.documentWorkspacesEnabled}
            fallback={
              <IconButton
                icon={<PlusLargeIcon size={14} />}
                onClick={() => void actions.addProject()}
                title="Add project"
                size="sm"
              />
            }
          >
            <MoreMenu
              iconOnly
              class="icon-btn"
              label={ADD_LABEL}
              icon={<PlusLargeIcon size={14} />}
              items={[
                {
                  label: 'Add project…',
                  icon: <FolderIcon size={14} />,
                  run: () => void actions.addProject(),
                },
                {
                  label: 'Open a document…',
                  title: 'Open a Markdown or HTML file',
                  icon: <DocumentIcon size={14} />,
                  run: () => void pickAndOpenDocument(),
                },
              ]}
            />
          </Show>
        </div>

        <div
          ref={taskListRef}
          class="sidebar-tree"
          role="group"
          aria-label="Projects and tasks"
          aria-activedescendant={focusedRowId()}
          // Without a row there is nothing to put the ring on.
          tabIndex={treeProjects().length + groupSize(tree().orphans) > 0 ? 0 : -1}
          onFocusOut={(e) => {
            // Solid also calls this for a dialog that a row opened.
            if (e.target !== e.currentTarget || e.relatedTarget) return;
            // A press beside every control, or a question about the row, which keeps its ring:
            // the dialog is only opening now. A window losing focus keeps its active element.
            queueMicrotask(() => {
              if (document.activeElement === document.body && !topDialog()) clearSidebarRow();
            });
          }}
          onContextMenu={(e) => {
            // The menu key asks the list, which has the keyboard; the row with the ring answers.
            // A press beside the rows comes here too, but with a mouse button.
            if (e.target !== e.currentTarget || e.button >= 0) return;
            const row = document.getElementById(focusedRowId() ?? '');
            if (!row) return;
            e.preventDefault();
            const { left: clientX, bottom: clientY } = row.getBoundingClientRect();
            const init = { bubbles: true, cancelable: true, clientX, clientY };
            row.dispatchEvent(new MouseEvent('contextmenu', init));
          }}
          onKeyDown={onListKeyDown}
        >
          <For each={treeProjects()}>
            {(project) => {
              const tasks = () => tasksOf(project.id);
              const restingId = `sidebar-resting-${project.id}`;
              return (
                <div class="sidebar-group">
                  <SidebarProjectRow
                    project={project}
                    taskCount={groupSize(tasks())}
                    waiting={waitingByProject().get(project.id) ?? 0}
                    actions={actions}
                  />
                  <div id={projectTasksId(project.id)} class="sidebar-rows">
                    <Show when={!project.tasksCollapsed}>
                      <For each={tasks().active}>
                        {(taskId) => <TaskEntry taskId={taskId} drag={drag} />}
                      </For>
                      <Show when={tasks().resting.length > 0}>
                        <SidebarFold
                          controls={restingId}
                          shown={project.restingTasksShown === true}
                          label={restingLabel(tasks().resting)}
                          title={`${project.restingTasksShown ? 'Hide' : 'Show'} the tasks you put away`}
                          onToggle={() =>
                            setRestingTasksShown(project.id, project.restingTasksShown !== true)
                          }
                        />
                        <div id={restingId} class="sidebar-rows">
                          <Show when={project.restingTasksShown}>
                            <RestingTasks taskIds={tasks().resting} />
                          </Show>
                        </div>
                      </Show>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
          <Show when={codeProjects().length === 0}>
            <p class="sidebar-empty">No projects yet.</p>
          </Show>

          {/* Tasks whose project is gone */}
          <Show when={groupSize(tree().orphans) > 0}>
            <div class="sidebar-group">
              <h3 class="sidebar-orphans">Other ({groupSize(tree().orphans)})</h3>
              <For each={tree().orphans.active}>
                {(taskId) => <TaskEntry taskId={taskId} drag={drag} />}
              </For>
              <RestingTasks taskIds={tree().orphans.resting} />
            </div>
          </Show>

          <SidebarDocuments />
        </div>

        {/* Always in the same place, above the footer, so it never scrolls away. */}
        <AttentionTray nowMs={nowMs()} />
        <SidebarFooter />
        <actions.Dialogs />
      </div>
      {/* Resize handle */}
      <div
        class={`resize-handle resize-handle-h${resizing() ? ' dragging' : ''}`}
        onMouseDown={handleResizeMouseDown}
      />
    </div>
  );
}

/** Snoozed tasks open as usual; minimized ones are restored first. */
function RestingTasks(props: { taskIds: readonly string[] }) {
  return (
    <For each={props.taskIds}>
      {(taskId) => (
        <Show when={store.tasks[taskId]?.collapsed} fallback={<TaskEntry taskId={taskId} />}>
          <MinimizedTaskEntry taskId={taskId} />
        </Show>
      )}
    </For>
  );
}
