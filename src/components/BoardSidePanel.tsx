import { Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { withoutViewTransition } from '../lib/viewTransition';
import { openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { closeBoardSidePanel } from '../store/project-pages';
import { projectThreadId, threadBeside, threadReplacesPage } from '../store/project-thread-view';
import { closeProjectThread } from '../store/project-thread';
import { setLibraryView } from '../store/library-page';
import { deletePanelUserSize, getPanelUserSize, setPanelUserSize } from '../store/ui';
import { createWaitingThreads } from '../store/waiting-threads';
import { focusBoardCard } from './task-board-keys';
import { ArrowLeftIcon, ChevronRightSmallIcon } from './icons';

const BOARD_WIDTH_KEY = 'board:side-panel';
/** A task in the project page's place is sized on its own: half the room there is not Plan's width. */
const THREAD_WIDTH_KEY = 'project-page:thread';
function widthKey(): string {
  return threadReplacesPage() ? THREAD_WIDTH_KEY : BOARD_WIDTH_KEY;
}
const MIN_WIDTH = 360;
/** The board keeps this much room so its first lane stays readable. */
const BOARD_MIN_WIDTH = 320;
/** Arrow keys on the handle of a panel right of the board; mirrored for one on its left. */
const KEY_STEPS: Record<string, number> = { ArrowLeft: 24, ArrowRight: -24 };

/** -1 when the panel sits right of the board, so a leftward move widens it. */
function widenSign(): number {
  return panelOnLeft() ? 1 : -1;
}

/** A task Project chat opened always sits on the right, whatever Plan's setting. */
function panelOnLeft(): boolean {
  return store.boardSidePanelLeft && !threadBeside();
}

/** The side panel's dragged width as a flex basis; unset falls back to the CSS default. */
export function boardSidePanelBasis(): string | undefined {
  const px = getPanelUserSize(widthKey());
  return px === undefined ? undefined : `${px}px`;
}

/**
 * Closes the side panel and returns focus to the card that opened it. A draft
 * stays: only its own Cancel discards it, after asking if anything was typed.
 */
export function closeSidePanel(): void {
  // At once, as it opens: a view transition restyles the whole page first, a long frame.
  withoutViewTransition(() => {
    // Read here, not before: a card opened just before applies first.
    const id = store.activeTaskId;
    closeBoardSidePanel();
    if (id) focusBoardCard(id);
  });
}

/**
 * Sits on the panel's edge facing the board, the boundary it collapses, so it
 * stays clear of the task header's own close button, which closes the task.
 * A draft gets none: only its own Cancel discards it. `onClose` replaces closing
 * Plan's side panel, for a task Project chat opened.
 */
export function BoardSidePanelClose(props: { onClose?: () => void }) {
  return (
    <Show when={!store.showNewTaskPanel}>
      <button
        type="button"
        class="edge-tab board-side-panel-close"
        title="Close side panel (Escape)"
        aria-label="Close side panel"
        onClick={() => (props.onClose ?? closeSidePanel)()}
      >
        {/* Points the way the panel leaves: towards its own edge of the window. */}
        <ChevronRightSmallIcon
          size={10}
          style={{ transform: panelOnLeft() ? 'scaleX(-1)' : undefined }}
        />
      </button>
    </Show>
  );
}

/** Clamps a panel width so both the panel and the board beside it stay usable. */
function clampWidth(panel: HTMLElement, width: number): number {
  // Beside Project chat on the project page, the page gives way as the board does.
  const board =
    document.querySelector('.task-board') ?? document.querySelector('.project-page-split');
  const panelWidth = panel.getBoundingClientRect().width;
  const room = board ? board.getBoundingClientRect().width - BOARD_MIN_WIDTH : 0;
  return Math.round(Math.max(MIN_WIDTH, Math.min(panelWidth + room, width)));
}

/** The side panel's edge facing the board: drag or arrow keys resize, double-click resets. */
export function BoardSidePanelHandle() {
  const [dragging, setDragging] = createSignal(false);
  const [range, setRange] = createSignal<{ now: number; max: number }>();
  let handle: HTMLDivElement | undefined;
  let stopDrag: (() => void) | undefined;
  onCleanup(() => stopDrag?.());

  // Assistive tech reads the width at any time, not only while the handle has the focus.
  onMount(() => {
    const panel = handle?.parentElement;
    if (!panel) return;
    measure(panel);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure(panel));
    observer.observe(panel);
    // The room it shares with the board sets how wide it can get.
    if (panel.parentElement) observer.observe(panel.parentElement);
    onCleanup(() => observer.disconnect());
  });

  function startDrag(e: MouseEvent) {
    const panel = (e.currentTarget as HTMLElement).parentElement;
    if (e.button !== 0 || !panel) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = panel.getBoundingClientRect().width;
    // The bound comes from the layout at drag start; the drag changes it.
    const max = clampWidth(panel, Infinity);
    setDragging(true);
    const sign = widenSign();
    const onMove = (ev: MouseEvent) =>
      setPanelUserSize(
        widthKey(),
        Math.round(Math.max(MIN_WIDTH, Math.min(max, startWidth + sign * (ev.clientX - startX)))),
      );
    stopDrag = () => {
      measure(panel);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
      stopDrag = undefined;
      setDragging(false);
    };
    const stop = () => stopDrag?.();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  }

  function measure(panel: HTMLElement) {
    const now = Math.round(panel.getBoundingClientRect().width);
    setRange({ now, max: clampWidth(panel, Infinity) });
  }

  function nudge(e: KeyboardEvent) {
    const step = (KEY_STEPS[e.key] ?? 0) * -widenSign();
    const panel = (e.currentTarget as HTMLElement).parentElement;
    if (!step || !panel) return;
    e.preventDefault();
    const width = clampWidth(panel, panel.getBoundingClientRect().width + step);
    setPanelUserSize(widthKey(), width);
    setRange({ now: width, max: range()?.max ?? width });
  }

  return (
    <div
      ref={handle}
      class="resize-handle resize-handle-h board-side-panel-handle"
      classList={{ dragging: dragging() }}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side panel"
      aria-valuenow={range()?.now}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={range()?.max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onMouseDown={startDrag}
      onKeyDown={nudge}
      onDblClick={(e) => {
        deletePanelUserSize([widthKey()]);
        if (e.currentTarget.parentElement) measure(e.currentTarget.parentElement);
      }}
    />
  );
}

/**
 * Above a task open in the project page's place: back to the Open tasks it
 * came from, and on to the next thread that asks something. Routine, so plain
 * text that firms up on hover.
 */
export function ProjectThreadBack() {
  const { questionsAfter } = createWaitingThreads(() => store.libraryProjectId);
  const questions = createMemo(() => questionsAfter(projectThreadId()));
  return (
    <div class="project-thread-back">
      <button
        type="button"
        title="Back to Open tasks"
        onClick={() => {
          // Opened from a link in the chat, the page may show another tab underneath.
          setLibraryView('threads');
          closeProjectThread();
        }}
      >
        <ArrowLeftIcon /> Open tasks
      </button>
      <Show when={questions()[0]}>
        {(next) => (
          <button
            type="button"
            class="project-thread-next"
            title={`Open ${store.tasks[next()]?.name ?? 'the next task'}, which waits for your answer`}
            onClick={() => openThread(next())}
          >
            Next question · {questions().length} left
          </button>
        )}
      </Show>
    </div>
  );
}
