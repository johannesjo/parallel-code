import '../components/chat/chat.css';
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { openTask } from '../components/board/task-state';
import {
  focusRequestCard,
  RequestCard,
  type RespondToRequest,
} from '../components/chat/RequestCard';
import { CloseIcon } from '../components/icons';
import { nextWaitingTaskId, PeekBody } from '../components/PromptPeek';
import { topDialog } from '../lib/dialog-stack';
import { invoke } from '../lib/ipc';
import { agentChatProvider, isAgentChat } from '../store/agent-chat';
import { store } from '../store/core';
import { getTaskOpenQuestion } from '../store/taskStatus';
import { openVizSidePanel } from '../store/visualizations';
import { closeVizAnswer, openVizAnswer, vizAnswer } from './answer-state';
import { placeBeside } from './place';

/**
 * How long the panel ignores clicks after a page opened it. A page can open it
 * at any moment, so without this it could time the panel under a click aimed
 * at the page and have the user approve something unseen. Browsers hold their
 * own permission prompts back the same way.
 */
const ANSWER_CLICK_DELAY_MS = 500;

/**
 * There is no message field here, so text typed on a button goes to its question's own field, or
 * to an approval's "what to do instead". On Submit it goes nowhere: it would replace an answer.
 */
function focusFieldHere(): void {
  const button = document.activeElement;
  const field =
    button?.closest('.chat-request-question')?.querySelector('input') ??
    button?.closest('.chat-request')?.querySelector<HTMLInputElement>('.chat-request-instead');
  field?.focus();
}

/** A chat agent's pending requests, answered as in its chat. */
function ChatRequests(props: { taskId: string; agentId: string; autoFocus: boolean }) {
  let list: HTMLDivElement | undefined;
  const respond: RespondToRequest = (request, reply) =>
    invoke(IPC.AgentChat, {
      action: 'respond',
      agentId: props.agentId,
      requestId: request.id,
      ...reply,
    });
  return (
    <div class="prompt-peek-body">
      <p class="prompt-peek-head">{store.tasks[props.taskId]?.name}</p>
      <div ref={list} class="chat-requests">
        <For each={store.agents[props.agentId]?.chatState?.requests ?? []}>
          {(request) => (
            <RequestCard
              agentName={agentChatProvider(props.agentId) === 'claude' ? 'Claude' : 'Codex'}
              request={request}
              respond={respond}
              // Never by itself: a page could open the panel while the user types.
              autoFocus={props.autoFocus}
              onResolved={() => focusRequestCard(list?.querySelector('.chat-request'))}
              onTyping={focusFieldHere}
            />
          )}
        </For>
      </div>
    </div>
  );
}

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
  // A press is held too: it would focus a control, and the next key typed would answer.
  const holdClicks = (event: MouseEvent) => {
    const opened = vizAnswer()?.openedAt ?? 0;
    if (Date.now() - opened >= ANSWER_CLICK_DELAY_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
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
            <ChatRequests
              taskId={t.taskId}
              agentId={t.agentId}
              autoFocus={vizAnswer()?.focus ?? false}
            />
          </Show>
        </section>
      )}
    </Show>
  );
}
