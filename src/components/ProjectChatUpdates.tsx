// What is on its way to Project chat, above its prompt box: one quiet line while it goes
// there by itself, the full boxes once something needs the user.

import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, Show, createMemo, type JSX } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import {
  isOwnMessage,
  outboxItemLabel,
  taskReportLabel,
  type ProjectChatOutboxItem,
  type StagedTaskReports,
  type TaskReport,
} from '../lib/project-chat-outbox';
import { fitsTerminal } from '../lib/project-chat-own-messages';
import { taskUsesAgentChat } from '../store/agent-chat';
import { agentThreads, openThread } from '../store/agent-threads';
import { store } from '../store/core';
import {
  autoSends,
  dismissStagedReports,
  editStagedReports,
  routineReports,
  sendStagedReports,
} from '../store/project-chat-reports';
import {
  discardFromOutbox,
  outboxWaitsForDecision,
  ownMessagesHeld,
  projectChatQueue,
  sendOwnMessagesOn,
} from '../store/project-chat-send';
import { AutoSendHint, KeepRunningHint, outboxWaitsForStart } from './ProjectChatHints';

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

/** The staged batch: its reports, and what the user can do with them. */
function StagedReports(props: { projectId: string; reports: TaskReport[] }) {
  return (
    <>
      <ReportList chatTaskId={kanbanAgentTaskId(props.projectId)} reports={props.reports} />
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
    </>
  );
}

/** What stands under the quiet line's count: when a part goes out, and the part itself. */
function QuietPart(props: { note: string; children: JSX.Element }) {
  return (
    <div class="project-chat-quiet-part">
      <div class="task-suggestion-label">{props.note}</div>
      {props.children}
    </div>
  );
}

const itemUpdates = (item: ProjectChatOutboxItem) =>
  item.kind === 'reports' ? item.reports.length : 1;

/** `waits`: what the user has to do first, if anything. */
function quietLine(
  reports: number,
  outbox: readonly ProjectChatOutboxItem[],
  waits: string,
): string {
  const count = outbox.reduce((sum, item) => sum + itemUpdates(item), reports);
  const kind = outbox.every((item) => item.kind === 'reports') ? 'task update' : 'update';
  if (waits)
    return count === 1 ? `1 ${kind} waits until ${waits}` : `${count} ${kind}s wait until ${waits}`;
  return count === 1
    ? `1 ${kind} goes to Project chat by itself`
    : `${count} ${kind}s go to Project chat by themselves`;
}

export function ProjectChatUpdates(props: {
  projectId: string;
  staged: StagedTaskReports | undefined;
  outbox: readonly ProjectChatOutboxItem[];
  /** The chat's message box lists the user's own messages, and why they are stuck. */
  chatListsOwn: boolean;
}) {
  /** What the user does first, which they see and decide right here: no fault. */
  const waitsForUser = () => {
    if (ownMessagesHeld(props.projectId)) return 'you send or remove your paused messages';
    if (outboxWaitsForDecision(props.projectId)) return 'you answer Project chat’s question';
    return '';
  };
  /** Why what waits cannot reach Project chat although nobody keeps it back. */
  const fault = () => {
    if (outboxWaitsForStart(props.projectId)) return 'Waiting until Project chat runs again';
    const failure = !props.chatListsOwn && projectChatQueue(props.projectId).failure;
    return failure ? `Not sent, trying again: ${failure}` : '';
  };
  const waitsFor = () =>
    fault() ||
    (waitsForUser()
      ? `Waiting until ${waitsForUser()}`
      : 'Waiting until Project chat is idle and its prompt box is empty');
  const sent = () =>
    autoSends(props.projectId)
      ? 'sent within 10 minutes, or sooner with a report that needs a decision'
      : 'not sent yet';
  const staged = () => props.staged?.reports ?? [];
  const quietReports = createMemo(() =>
    autoSends(props.projectId) && routineReports(staged()) ? staged() : [],
  );
  // What the user wrote themselves is theirs to see until it is sent.
  const quietOutbox = createMemo(() =>
    fault() || props.outbox.some(isOwnMessage) ? [] : props.outbox,
  );
  const outboxList = () => (
    <ul class="project-chat-tray-list">
      <For each={props.outbox}>
        {(item) => <OutboxItem projectId={props.projectId} item={item} />}
      </For>
    </ul>
  );
  return (
    <>
      <Show when={quietReports().length > 0 || quietOutbox().length > 0}>
        <details class="project-chat-quiet" aria-label="Updates for Project chat">
          <summary>
            <span>
              {quietLine(
                quietReports().length,
                quietOutbox(),
                quietOutbox().length ? waitsForUser() : '',
              )}
            </span>
            <span class="project-chat-quiet-view">View</span>
          </summary>
          <Show when={quietReports().length > 0}>
            <QuietPart note={`Task reports, ${sent()}`}>
              <StagedReports projectId={props.projectId} reports={quietReports()} />
            </QuietPart>
          </Show>
          <Show when={quietOutbox().length > 0}>
            <QuietPart note={waitsFor()}>{outboxList()}</QuietPart>
          </Show>
        </details>
      </Show>
      <Show when={staged().length > 0 && quietReports().length === 0}>
        <details class="task-suggestion" aria-label="Task reports" open>
          <summary>
            Task reports ({staged().length}), {sent()}
          </summary>
          <StagedReports projectId={props.projectId} reports={staged()} />
        </details>
      </Show>
      <Show when={props.outbox.length > 0 && quietOutbox().length === 0}>
        <article class="task-suggestion" aria-label="Waiting for Project chat">
          <div class="task-suggestion-label project-chat-tray-head">
            <span>{waitsFor()}</span>
            <KeepRunningHint projectId={props.projectId} />
          </div>
          {outboxList()}
        </article>
      </Show>
    </>
  );
}
