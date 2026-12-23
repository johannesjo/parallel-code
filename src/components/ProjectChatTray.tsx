import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, createMemo, onCleanup, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { taskUsesAgentChat } from '../store/agent-chat';
import { isAgentSuspended } from '../store/agent-suspend';
import { agentThreads, openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { triggerFocus } from '../store/focused-panel';
import { projectChatDecision } from '../store/project-chat-decision';
import { setPrefillPrompt } from '../store/tasks';
import {
  isOwnMessage,
  outboxItemLabel,
  taskReportLabel,
  type ProjectChatOutboxItem,
  type TaskReport,
} from '../lib/project-chat-outbox';
import { fitsTerminal } from '../lib/project-chat-own-messages';
import {
  autoSends,
  dismissStagedReports,
  editStagedReports,
  routineReports,
  sendStagedReports,
  stagedTaskReports,
} from '../store/project-chat-reports';
import {
  discardFromOutbox,
  markProjectChatRendered,
  outboxWaitsForDecision,
  ownMessagesHeld,
  projectChatOutbox,
  projectChatQueue,
  sendOwnMessagesOn,
} from '../store/project-chat-send';
import { finishedTasks } from '../store/finished-tasks';
import { scheduleProposals } from '../store/schedule-proposals';
import { taskProposals } from '../store/task-proposals';
import { queuedTasks } from '../store/task-queue';
import { FinishedTasks } from './FinishedTasks';
import { createHeldRows } from './held-rows';
import { createProjectMemory } from './MemoryPanel';
import {
  AutoSendHint,
  ConfirmTasksHint,
  createConfirmHintTask,
  KeepRunningHint,
  outboxWaitsForStart,
} from './ProjectChatHints';
import { MemoryProposalCards, MemoryReadError, memoryProposals } from './ProjectMemoryCards';
import { ScheduleProposalCards } from './ProjectScheduleCards';
import { QueuedTasks } from './QueuedTasks';
import { TaskProposalCards } from './TaskSuggestionCards';

function ReportList(props: { chatTaskId: string; reports: TaskReport[] }) {
  // A saved report can outlive its task or the user's handover.
  const threads = createMemo(() => agentThreads(props.chatTaskId));
  return (
    <ul class="project-chat-tray-list">
      <For each={props.reports}>
        {(report) => (
          <li>
            <Show
              when={threads().find((task) => task.id === report.taskId && !task.closingStatus)}
              fallback={taskReportLabel(report)}
            >
              {(task) => (
                <button
                  type="button"
                  class="project-chat-report-link"
                  title={`Open the task ${task().name}`}
                  onClick={() => openThread(task().id)}
                >
                  {taskReportLabel(report)}
                </button>
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** An item that waits in the outbox, with what the user can do about it. */
function OutboxItem(props: { projectId: string; item: ProjectChatOutboxItem }) {
  const label = () => outboxItemLabel(props.item);
  // The user's own messages are listed here only where no chat shows them.
  const own = () => (isOwnMessage(props.item) ? props.item : undefined);
  const needsChat = () => {
    const message = own();
    return !!message && !fitsTerminal(message);
  };
  const inTerminal = () => !taskUsesAgentChat(store.tasks[kanbanAgentTaskId(props.projectId)]);
  return (
    <li class="project-chat-tray-item">
      <Show
        when={props.item.kind === 'reports' && props.item.reports}
        fallback={
          <span>
            {label()}
            {needsChat() && inTerminal() ? ' (needs the Chat view)' : ''}
          </span>
        }
      >
        {(reports) => (
          <details>
            <summary>{label()}</summary>
            <ReportList chatTaskId={kanbanAgentTaskId(props.projectId)} reports={reports()} />
          </details>
        )}
      </Show>
      <Show when={own()?.held && !needsChat()}>
        <button
          type="button"
          aria-label={`Send ${label()}`}
          title="Project chat was stopped or restarted while this waited. Send it once it is idle."
          onClick={() => sendOwnMessagesOn(props.projectId, props.item.id)}
        >
          Send
        </button>
      </Show>
      <button
        type="button"
        aria-label={`Discard ${label()}`}
        onClick={() => discardFromOutbox(props.projectId, props.item.id)}
      >
        Discard
      </button>
    </li>
  );
}

/**
 * Suggestions, staged reports and pending deliveries beside the composer.
 * Mounted with the chat or terminal, so the outbox knows when to check readiness.
 */
export function ProjectChatTray(props: { projectId: string }) {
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
  function outboxWaitsFor(): string {
    if (outboxWaitsForStart(props.projectId)) return 'Waiting until Project chat runs again';
    if (ownMessagesHeld(props.projectId))
      return 'Waiting until you send or remove your paused messages';
    if (outboxWaitsForDecision(props.projectId))
      return 'Waiting until you answer Project chat’s question';
    const failure = !chatListsOwn() && projectChatQueue(props.projectId).failure;
    if (failure) return `Not sent, trying again: ${failure}`;
    return 'Waiting until Project chat is idle and its prompt box is empty';
  }
  const finished = createHeldRows(() => finishedTasks(props.projectId));
  const queue = createHeldRows(() => queuedTasks(chatTaskId()));
  const startedTask = createConfirmHintTask(untrack(() => props.projectId));
  const memory = createProjectMemory(() => store.projects.find((p) => p.id === props.projectId));
  return (
    <Show
      when={
        decision()?.answers ||
        finished.rows().length > 0 ||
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
        <Show when={finished.rows().length > 0}>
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
        <Show when={staged()}>
          {(batch) => (
            <details
              class="task-suggestion"
              aria-label="Task reports"
              open={!autoSends(props.projectId) || !routineReports(batch().reports)}
            >
              <summary>
                Task reports ({batch().reports.length}),{' '}
                {autoSends(props.projectId)
                  ? 'sent within 10 minutes, or sooner with a report that needs a decision'
                  : 'not sent yet'}
              </summary>
              <ReportList chatTaskId={chatTaskId()} reports={batch().reports} />
              <div class="task-suggestion-actions">
                <button
                  type="button"
                  class="task-suggestion-start"
                  title="Send these reports to Project chat; they wait while it works"
                  onClick={() => sendStagedReports(props.projectId)}
                >
                  Send
                </button>
                <button
                  type="button"
                  title="Move the reports into the prompt box to change before sending"
                  onClick={() => editStagedReports(props.projectId)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  class="task-suggestion-dismiss"
                  onClick={() => dismissStagedReports(props.projectId)}
                >
                  Dismiss
                </button>
                <AutoSendHint projectId={props.projectId} />
              </div>
            </details>
          )}
        </Show>
        <Show when={outbox().length > 0}>
          <article class="task-suggestion" aria-label="Waiting for Project chat">
            <div class="task-suggestion-label project-chat-tray-head">
              <span>{outboxWaitsFor()}</span>
              <KeepRunningHint projectId={props.projectId} />
            </div>
            <ul class="project-chat-tray-list">
              <For each={outbox()}>
                {(item) => <OutboxItem projectId={props.projectId} item={item} />}
              </For>
            </ul>
          </article>
        </Show>
      </section>
    </Show>
  );
}
