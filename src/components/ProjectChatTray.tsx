import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, createEffect, createSignal, on, onCleanup, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { holdPress } from '../lib/click-hold';
import { errMessage } from '../lib/log';
import { isOwnMessage } from '../lib/project-chat-outbox';
import { taskUsesAgentChat } from '../store/agent-chat';
import { isAgentSuspended } from '../store/agent-suspend';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { projectChatDecision } from '../store/project-chat-decision';
import { stagedTaskReports } from '../store/project-chat-reports';
import {
  markProjectChatRendered,
  projectChatOutbox,
  projectChatQueue,
} from '../store/project-chat-send';
import { StartedAlone, createConfirmHintTask } from './ProjectChatHints';
import { ProjectChatUpdates } from './ProjectChatUpdates';

/** What Project chat asks now, with the answers it suggests. */
function CurrentQuestion(props: { projectId: string }) {
  const chatTaskId = () => kanbanAgentTaskId(props.projectId);
  const decision = () => projectChatDecision(chatTaskId());
  const [shownAt, setShownAt] = createSignal(Date.now());
  const [answered, setAnswered] = createSignal<number>();
  // It appears by itself, right where the user may be about to click into the prompt box.
  createEffect(
    on(
      () => decision()?.since,
      () => setShownAt(Date.now()),
    ),
  );
  /** The user's own words go first; an answer would pass them by. */
  const draftBusy = () => {
    const task = store.tasks[chatTaskId()];
    return (
      !task ||
      !!(
        task.promptDraftActive ||
        task.promptDraft ||
        task.prefillPrompt ||
        task.initialPrompt ||
        task.terminalInputPending
      )
    );
  };
  function send(answer: string) {
    const asked = decision();
    if (draftBusy() || !asked?.answers?.includes(answer) || answered() === asked.since) return;
    try {
      projectChatQueue(props.projectId).add(answer, []);
      // Once: the question stays until Project chat has the answer.
      setAnswered(asked.since);
    } catch (error) {
      showNotification(`Not sent: ${errMessage(error)}`, { tone: 'error' });
    }
  }
  return (
    <Show when={decision()?.answers}>
      {(answers) => (
        <article class="task-suggestion" aria-label="Suggested answers">
          <div class="task-suggestion-title">{decision()?.question}</div>
          <div
            class="task-suggestion-actions"
            ref={(el) => {
              const hold = (event: MouseEvent) => {
                if (event.detail !== 0) holdPress(event, shownAt());
              };
              el.addEventListener('mousedown', hold, true);
              el.addEventListener('click', hold, true);
            }}
          >
            <For each={answers()}>
              {(answer) => (
                <button
                  type="button"
                  disabled={draftBusy() || answered() === decision()?.since}
                  title={
                    draftBusy()
                      ? 'Send or clear what is in the prompt box first'
                      : 'Sends this answer to Project chat'
                  }
                  onClick={() => send(answer)}
                >
                  {answer}
                </button>
              )}
            </For>
          </div>
        </article>
      )}
    </Show>
  );
}

/**
 * Between the conversation and the prompt box: what Project chat asks now, and what is on its
 * way to it. Everything else is in the Open tasks list. Mounted with the chat or terminal, so the
 * outbox knows when to check readiness.
 */
export function ProjectChatTray(props: { projectId: string }) {
  // One mount per session: the pane keys it by task, and a task is one project's.
  onCleanup(markProjectChatRendered(untrack(() => props.projectId)));
  const chatTaskId = () => kanbanAgentTaskId(props.projectId);
  const staged = () => stagedTaskReports(props.projectId);
  /** The chat's message box lists what the user wrote; a terminal's has no place for it. */
  const chatListsOwn = () => {
    const task = store.tasks[chatTaskId()];
    return taskUsesAgentChat(task) && !isAgentSuspended(store.agents[task.agentIds[0]]);
  };
  const outbox = () => {
    const items = projectChatOutbox(props.projectId);
    return chatListsOwn() ? items.filter((item) => !isOwnMessage(item)) : items;
  };
  const startedTask = createConfirmHintTask(untrack(() => props.projectId));
  return (
    <Show
      when={
        projectChatDecision(chatTaskId())?.answers ||
        staged() ||
        outbox().length > 0 ||
        startedTask()
      }
    >
      <section class="task-suggestions project-chat-tray" aria-label="For Project chat">
        <CurrentQuestion projectId={props.projectId} />
        <StartedAlone projectId={props.projectId} task={startedTask()} />
        <ProjectChatUpdates
          projectId={props.projectId}
          staged={staged()}
          outbox={outbox()}
          chatListsOwn={chatListsOwn()}
        />
      </section>
    </Show>
  );
}
