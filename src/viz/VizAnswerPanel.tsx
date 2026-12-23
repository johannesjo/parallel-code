import { Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { openTask } from '../components/board/task-state';
import { ChatRequests } from '../components/chat/ChatRequests';
import { CloseIcon } from '../components/icons';
import { nextWaitingTaskId, PeekBody } from '../components/PromptPeek';
import { holdPress } from '../lib/click-hold';
import { topDialog } from '../lib/dialog-stack';
import { isAgentChat } from '../store/agent-chat';
import { store } from '../store/core';
import { getTaskOpenQuestion } from '../store/taskStatus';
import { openVizSidePanel } from '../store/visualizations';
import { closeVizAnswer, openVizAnswer, vizAnswer } from './answer-state';
import { placeBeside } from './place';

/**
 * The question a task's agent waits on, over the visualization, answered in the
 * app's own controls: the page that opened it never sees the question or the
 * answer. It does not take the keyboard by itself; Tab from the page's last
 * control, or a click, reaches it.
 */
export function VizAnswerPanel(props: {
  /** Where the keyboard goes when the panel closes with it. */
  restoreFocus: () => void;
}) {
  let panel: HTMLElement | undefined;
  // A request that arrived after its page went is not this page's to show.
  closeVizAnswer();
  const target = createMemo(
    () => {
      const taskId = vizAnswer()?.taskId;
      const agentId = taskId && getTaskOpenQuestion(taskId)?.agentId;
      return taskId && agentId ? { taskId, agentId, reply: false } : null;
    },
    null,
    // Only another agent gets a fresh body; an unchanged one keeps a half-typed reply.
    { equals: (a, b) => a?.taskId === b?.taskId && a?.agentId === b?.agentId },
  );
  // Beside the task where the page drew it, if it said; the stylesheet's corner otherwise.
  const [spot, setSpot] = createSignal<{ left: number; top: number } | null>(null);
  const place = () => {
    const near = vizAnswer()?.near;
    const stage = panel?.parentElement;
    if (!near || !panel || !stage) return setSpot(null);
    const size = { width: panel.offsetWidth, height: panel.offsetHeight };
    setSpot(placeBeside(near, size, { width: stage.clientWidth, height: stage.clientHeight }));
  };
  const spotStyle = () => {
    const at = spot();
    return at ? { left: `${at.left}px`, top: `${at.top}px`, right: 'auto' } : {};
  };
  // Again as a question grows or shrinks and as the window does, so it stays inside the view.
  createEffect(() => {
    if (!target() || !panel) return;
    place();
    const watch = new ResizeObserver(place);
    watch.observe(panel);
    if (panel.parentElement) watch.observe(panel.parentElement);
    onCleanup(() => watch.disconnect());
  });
  // Answered, here or elsewhere: nothing is left to show.
  createEffect(() => {
    if (vizAnswer() && !target()) closeVizAnswer();
  });
  // The keyboard left with the panel's content: hand it back rather than drop it on the body,
  // unless the user moved on by keyboard and the next question takes it.
  createEffect(
    on(
      target,
      () => {
        if (vizAnswer()?.focus) return;
        const restore = props.restoreFocus;
        queueMicrotask(() => {
          const active = document.activeElement;
          if (!active || active === document.body) restore();
        });
      },
      { defer: true },
    ),
  );
  const close = (refocus: boolean) => {
    const held = !!panel?.contains(document.activeElement);
    closeVizAnswer();
    if (refocus && held) props.restoreFocus();
  };
  // Beside the page, as a click on the task there shows it.
  const showBeside = (taskId: string) => {
    const task = store.tasks[taskId];
    closeVizAnswer();
    if (!task) return;
    openVizSidePanel();
    openTask(task);
  };
  // Escape closes the panel before the view, unless a dialog above both takes it.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !vizAnswer() || topDialog() !== null) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  };
  document.addEventListener('keydown', onKeyDown, true);
  // A page can open the panel at any moment, so it could time it under a click aimed at the page.
  const holdClicks = (event: MouseEvent) => holdPress(event, vizAnswer()?.openedAt ?? 0);
  onCleanup(() => {
    document.removeEventListener('keydown', onKeyDown, true);
    closeVizAnswer();
  });
  return (
    <Show when={target()} keyed>
      {(t) => (
        <section
          ref={(element) => {
            panel = element;
            // Captured on the panel itself, so no control inside hears a held click.
            element.addEventListener('mousedown', holdClicks, true);
            element.addEventListener('click', holdClicks, true);
          }}
          class="prompt-peek viz-answer"
          style={spotStyle()}
          role="dialog"
          aria-label={`Question from ${store.tasks[t.taskId]?.name ?? 'task'}`}
        >
          <button
            type="button"
            class="viz-answer-close"
            title="Close"
            aria-label="Close"
            onClick={() => close(true)}
          >
            <CloseIcon size={12} />
          </button>
          <Show
            when={isAgentChat(store.tasks[t.taskId], t.agentId)}
            fallback={
              <PeekBody
                target={t}
                autoFocus={vizAnswer()?.focus}
                onDone={close}
                onOpenTask={() => showBeside(t.taskId)}
                onNext={() => {
                  const next = nextWaitingTaskId(t.taskId);
                  // Where this one was: the page did not say where the next task is.
                  const near = vizAnswer()?.near;
                  if (next) openVizAnswer(next, { focus: true, ...(near ? { near } : {}) });
                }}
              />
            }
          >
            <div class="prompt-peek-body">
              <p class="prompt-peek-head">{store.tasks[t.taskId]?.name}</p>
              {/* Never by itself: a page could open the panel while the user types. */}
              <ChatRequests agentId={t.agentId} autoFocus={vizAnswer()?.focus ?? false} />
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
