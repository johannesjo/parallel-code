import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, onCleanup, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { taskUsesAgentChat } from '../store/agent-chat';
import { isAgentSuspended } from '../store/agent-suspend';
import { store } from '../store/core';
import { triggerFocus } from '../store/focused-panel';
import { projectChatDecision } from '../store/project-chat-decision';
import { setPrefillPrompt } from '../store/tasks';
import { isOwnMessage } from '../lib/project-chat-outbox';
import { stagedTaskReports } from '../store/project-chat-reports';
import { markProjectChatRendered, projectChatOutbox } from '../store/project-chat-send';
import { finishedTasks } from '../store/finished-tasks';
import { scheduleProposals } from '../store/schedule-proposals';
import { taskProposals } from '../store/task-proposals';
import { queuedTasks } from '../store/task-queue';
import { FinishedTasks } from './FinishedTasks';
import { createHeldRows } from './held-rows';
import { createProjectMemory } from './MemoryPanel';
import { ConfirmTasksHint, createConfirmHintTask } from './ProjectChatHints';
import { ProjectChatUpdates } from './ProjectChatUpdates';
import { MemoryProposalCards, MemoryReadError, memoryProposals } from './ProjectMemoryCards';
import { ScheduleProposalCards } from './ProjectScheduleCards';
import { QueuedTasks } from './QueuedTasks';
import { TaskProposalCards } from './TaskSuggestionCards';

/**
 * Suggestions, staged reports and pending deliveries beside the composer.
 * Mounted with the chat or terminal, so the outbox knows when to check readiness.
 */
export function ProjectChatTray(props: {
  projectId: string;
  /** The page beside it lists the tasks in Threads, each finished one with its own button. */
  besideThreads?: boolean;
}) {
  // One mount per session: the pane keys it by task, and a task is one project's.
  onCleanup(markProjectChatRendered(untrack(() => props.projectId)));
  const chatTaskId = () => kanbanAgentTaskId(props.projectId);
  const decision = () => projectChatDecision(chatTaskId());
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
  function draftAnswer(answer: string) {
    if (draftBusy() || !decision()?.answers?.includes(answer)) return;
    const taskId = chatTaskId();
    setPrefillPrompt(taskId, answer);
    queueMicrotask(() => triggerFocus(`${taskId}:prompt`));
  }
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
  const finished = createHeldRows(() => finishedTasks(props.projectId));
  const showsFinished = () => !props.besideThreads && finished.rows().length > 0;
  const queue = createHeldRows(() => queuedTasks(chatTaskId()));
  const startedTask = createConfirmHintTask(untrack(() => props.projectId));
  const memory = createProjectMemory(() => store.projects.find((p) => p.id === props.projectId));
  return (
    <Show
      when={
        decision()?.answers ||
        showsFinished() ||
        taskProposals(chatTaskId()).length > 0 ||
        memory.view.error ||
        memoryProposals(memory).length > 0 ||
        scheduleProposals(props.projectId).length > 0 ||
        queue.rows().length > 0 ||
        staged() ||
        outbox().length > 0 ||
        startedTask()
      }
    >
      <section class="task-suggestions project-chat-tray" aria-label="For Project chat">
        <Show when={decision()?.answers}>
          {(answers) => (
            <article class="task-suggestion" aria-label="Suggested answers">
              <div class="task-suggestion-title">{decision()?.question}</div>
              <div class="task-suggestion-actions">
                <For each={answers()}>
                  {(answer) => (
                    <button
                      type="button"
                      disabled={draftBusy()}
                      title="Put this answer in the prompt box to edit before sending"
                      onClick={() => draftAnswer(answer)}
                    >
                      {answer}
                    </button>
                  )}
                </For>
              </div>
            </article>
          )}
        </Show>
        <Show when={showsFinished()}>
          <FinishedTasks list={finished} />
        </Show>
        <ConfirmTasksHint projectId={props.projectId} task={startedTask()} />
        <MemoryReadError memory={memory} />
        {/* A task reads the memory as it starts, so the goal and rules Project chat
            proposes come before the tasks it proposes; what other tasks noted can wait. */}
        <MemoryProposalCards projectId={props.projectId} memory={memory} from="project-chat" />
        <TaskProposalCards creatorTaskId={chatTaskId()} />
        <MemoryProposalCards projectId={props.projectId} memory={memory} from="tasks" />
        <ScheduleProposalCards projectId={props.projectId} />
        <Show when={queue.rows().length > 0}>
          <QueuedTasks creatorTaskId={chatTaskId()} list={queue} />
        </Show>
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
