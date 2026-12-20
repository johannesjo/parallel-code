import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, onCleanup, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { outboxItemLabel, taskReportLabel } from '../lib/project-chat-outbox';
import {
  autoSends,
  dismissStagedReports,
  editStagedReports,
  sendStagedReports,
  stagedTaskReports,
} from '../store/project-chat-reports';
import {
  discardFromOutbox,
  markProjectChatRendered,
  outboxWaitsForDecision,
  projectChatOutbox,
} from '../store/project-chat-send';
import { taskProposals } from '../store/task-proposals';
import {
  AutoSendHint,
  ConfirmTasksHint,
  createConfirmHintTask,
  KeepRunningHint,
  outboxWaitsForStart,
} from './ProjectChatHints';
import { TaskProposalCards } from './TaskSuggestionCards';

/**
 * Above Project chat's prompt box: the tasks it proposed while the user
 * confirms tasks first, a staged batch of task reports with Send, Edit and
 * Dismiss, and what waits in the outbox with Discard. Rendered with the chat's
 * terminal (see HiddenAgentPane's `beforePrompt`), so it also tells the outbox
 * that the terminal is mounted and its readiness can be read.
 */
export function ProjectChatTray(props: { projectId: string }) {
  // One mount per terminal: the pane keys it by task, and a task is one project's.
  onCleanup(markProjectChatRendered(untrack(() => props.projectId)));
  const chatTaskId = () => kanbanAgentTaskId(props.projectId);
  const staged = () => stagedTaskReports(props.projectId);
  const outbox = () => projectChatOutbox(props.projectId);
  const startedTask = createConfirmHintTask(untrack(() => props.projectId));
  return (
    <Show
      when={
        taskProposals(chatTaskId()).length > 0 || staged() || outbox().length > 0 || startedTask()
      }
    >
      <section class="task-suggestions project-chat-tray" aria-label="For Project chat">
        <ConfirmTasksHint projectId={props.projectId} task={startedTask()} />
        <TaskProposalCards creatorTaskId={chatTaskId()} />
        <Show when={staged()}>
          {(batch) => (
            <article class="task-suggestion" aria-label="Task reports">
              <div class="task-suggestion-label">
                Task reports ({batch().reports.length}),{' '}
                {autoSends(props.projectId)
                  ? 'sent within 10 minutes, or sooner with a report that needs a decision'
                  : 'not sent yet'}
              </div>
              <ul class="project-chat-tray-list">
                <For each={batch().reports}>{(report) => <li>{taskReportLabel(report)}</li>}</For>
              </ul>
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
            </article>
          )}
        </Show>
        <Show when={outbox().length > 0}>
          <article class="task-suggestion" aria-label="Waiting for Project chat">
            <div class="task-suggestion-label project-chat-tray-head">
              <span>
                {outboxWaitsForStart(props.projectId)
                  ? 'Waiting until Project chat runs again'
                  : outboxWaitsForDecision(props.projectId)
                    ? 'Waiting until you answer Project chat’s question'
                    : 'Waiting until Project chat is idle and its prompt box is empty'}
              </span>
              <KeepRunningHint projectId={props.projectId} />
            </div>
            <ul class="project-chat-tray-list">
              <For each={outbox()}>
                {(item) => (
                  <li class="project-chat-tray-item">
                    <span>{outboxItemLabel(item)}</span>
                    <button
                      type="button"
                      aria-label={`Discard ${outboxItemLabel(item)}`}
                      onClick={() => discardFromOutbox(props.projectId, item.id)}
                    >
                      Discard
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </article>
        </Show>
      </section>
    </Show>
  );
}
