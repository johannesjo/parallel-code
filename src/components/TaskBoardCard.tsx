import { Show, createMemo, createSignal, onCleanup } from 'solid-js';
import { formatRelativeAge } from '../lib/relativeAge';
import { isTaskBackgrounded } from '../store/background-tasks';
import { store } from '../store/core';
import { setPendingAction } from '../store/focus';
import { localMergeLabel } from '../store/local-merge';
import { getPrChecks } from '../store/pr-checks-state';
import { hasOwnWorktree, KEEP_WORKTREE_TITLE } from '../store/task-removal';
import { taskLeadPr, taskLeadWatchId, taskLinkedPrUrl } from '../store/task-prs';
import { taskWrapUp } from '../store/task-wrap-up';
import { getProject } from '../store/projects';
import { ClockIcon } from './icons';
import { ProjectSwatch } from './ProjectSwatch';
import { getTaskOpenQuestion, isTaskTerminalBusy } from '../store/taskStatus';
import { retryCloseTask } from '../store/tasks';
import type { Task } from '../store/types';
import { CardAnswers, createCardQuestion, pressAnswerKey, questionText } from './board/CardAnswers';
import { activityLine, agentName, boardNow, stateLabel } from '../store/task-state';
import { ASK_ACTION, AskRow, TaskGlyph, TaskLine, TaskPr, openBeside } from './board/TaskStatus';
import { openPromptPeek } from './PromptPeek';
import { focusBoardCard } from './task-board-keys';
import {
  boardCheck,
  boardTaskState,
  subtaskWaitLabel,
  type BoardLaneId,
} from '../store/task-board-lanes';
import { createTaskContextMenu } from './task-context-menu';
import { pendingTaskSuggestions } from '../store/task-suggestions';
import { waitedTaskName } from '../store/snooze-until-task';

/** Why the card is set aside: when its snooze ends, or that it is minimized. */
function setAsideLabel(task: Task): string {
  if (!isTaskBackgrounded(task.id)) return 'Minimized';
  if (task.snoozedUntilTaskId) return `Until ${waitedTaskName(task.snoozedUntilTaskId)} is done`;
  if (task.snoozedUntil === undefined) return task.snoozedUntilCi ? 'Until CI finishes' : '';
  const until = new Date(task.snoozedUntil);
  return `Until ${until.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

/** Offers another try at a close whose teardown failed; the activity line spells out the error. */
function CloseFailed(props: { task: Task }) {
  return (
    <div class="task-board-ask close-failure">
      <span class="task-board-ask-label">Close failed</span>
      <span class="task-board-actions">
        <button
          type="button"
          class="task-board-act"
          onClick={() => void retryCloseTask(props.task.id)}
        >
          Retry
        </button>
        <Show when={hasOwnWorktree(props.task)}>
          <button
            type="button"
            class="task-board-act"
            title={KEEP_WORKTREE_TITLE}
            onClick={() => void retryCloseTask(props.task.id, { keepWorktree: true })}
          >
            Remove from app
          </button>
        </Show>
      </span>
    </div>
  );
}

/**
 * A card's project: its swatch and name, or nothing for no project. On a card
 * the title's click area covers the label, so only a caller outside a card asks
 * for its tooltip; a card names the project in its own tooltip instead.
 */
export function BoardProjectLabel(props: {
  projectId: string | null | undefined;
  tooltip?: boolean;
}) {
  const project = () => (props.projectId ? getProject(props.projectId) : undefined);
  return (
    <Show when={project()}>
      {(p) => (
        <span class="task-board-project" title={props.tooltip ? p().name : undefined}>
          <Show
            when={p().icon}
            fallback={<i style={{ background: p().color }} aria-hidden="true" />}
          >
            {(icon) => <ProjectSwatch color={p().color} icon={icon()} size={8} />}
          </Show>
          <span>{p().name}</span>
        </span>
      )}
    </Show>
  );
}

/** A subtask's coordinator, while it is open. */
function parentTask(task: Task): Task | undefined {
  return task.coordinatedBy ? store.tasks[task.coordinatedBy] : undefined;
}

/** Lines the branch's commits changed since the base, or nothing when none are known or changed. */
function DiffCount(props: { taskId: string }) {
  const git = () => store.taskGitStatus[props.taskId];
  const added = () => git()?.lines_added ?? 0;
  const removed = () => git()?.lines_removed ?? 0;
  return (
    <Show when={added() + removed() > 0}>
      <span class="task-board-diff">
        <span class="add">+{added()}</span> <span class="rem">−{removed()}</span>
      </span>
    </Show>
  );
}

function CardMeta(props: { task: Task; since: number | undefined }) {
  return (
    <div class="task-board-meta">
      <BoardProjectLabel projectId={props.task.projectId} />
      <span class="task-board-agent">
        <span>
          {agentName(props.task)}
          <Show when={props.task.scheduleId}>
            {/* A space, so the two are read out as separate words. */}{' '}
            <span class="task-board-scheduled">Scheduled</span>
          </Show>
        </span>
      </span>
      <Show when={props.since}>
        {(since) => <span class="task-board-age">{formatRelativeAge(since(), boardNow())}</span>}
      </Show>
      <DiffCount taskId={props.task.id} />
    </div>
  );
}

/** A headed list for the card's tooltip, or nothing for no items. */
function tooltipList(heading: string, items: readonly string[] | undefined): string | undefined {
  return items?.length ? [heading, ...items.map((item) => `• ${item}`)].join('\n') : undefined;
}

/**
 * The card's tooltip. The title's click area covers the whole card, so the
 * labels under it cannot show tooltips of their own: what they would say goes
 * here — the project and agent, which a narrow card cuts or drops, that the age
 * counts the wait, and the items behind the loose-ends and suggested-tasks rows.
 */
function cardTooltip(
  task: Task,
  notes: { waiting: boolean; looseEnds: readonly string[] | undefined },
): string {
  const project = task.projectId ? getProject(task.projectId)?.name : undefined;
  return [
    task.name,
    project,
    agentName(task),
    task.scheduleId ? 'Scheduled' : undefined,
    notes.waiting ? 'Waiting for an answer' : undefined,
    tooltipList('Loose ends:', notes.looseEnds),
    tooltipList(
      'Suggested tasks:',
      pendingTaskSuggestions(task).map((sg) => sg.title),
    ),
  ]
    .filter(Boolean)
    .join('\n');
}

/** One task on the all-tasks board; clicking anywhere opens it beside the board. */
export function TaskBoardCard(props: { task: Task; lane: BoardLaneId }) {
  const state = createMemo(() => boardTaskState(props.task));
  const checking = createMemo(() => boardCheck(props.task));
  const activity = createMemo(() => activityLine(props.task));
  // activityLine falls back to the agent's name, which the meta row already
  // shows; the branch says more and keeps the line from standing empty.
  const fromAgent = () => !activity().text || activity().text === agentName(props.task);
  const closing = () =>
    props.task.closingStatus === 'closing' || props.task.closingStatus === 'removing';
  const closeErrorText = () =>
    props.task.closingStatus === 'error' ? props.task.closingError : undefined;
  // A queued check is not working yet, so the card keeps its resting glyph.
  const spinning = () => (checking()?.queued ? undefined : checking()?.label);
  // Names the cause of a card's spinner, or the wait for one, where its activity goes, so no row reflows.
  const busy = () =>
    checking()?.label ||
    subtaskWaitLabel(props.task) ||
    (isTaskTerminalBusy(props.task.id) ? 'Terminal busy' : '');
  const activityText = () => {
    if (closing()) return 'Closing…';
    // Spelled out on the card, not only in a tooltip, so keyboard users see why.
    const closeError = closeErrorText();
    if (closeError) return closeError;
    const shownQuestion = answers();
    if (shownQuestion) return questionText(shownQuestion.menu);
    return busy() || (fromAgent() ? props.task.branchName : activity().text);
  };
  const shown = () => store.boardPeek && store.activeTaskId === props.task.id;
  const question = () => getTaskOpenQuestion(props.task.id);
  const ask = () =>
    props.lane === 'needs' && !props.task.closingStatus ? ASK_ACTION[state()] : undefined;
  // The agent's own choices, read off its screen, answer it from the card.
  const answers = createCardQuestion(
    () => props.task.id,
    () => !!ask() && state() === 'needs_input',
  );
  const [whole, setWhole] = createSignal(false);
  const onCardKeyDown = (event: KeyboardEvent) => {
    if (answers()) pressAnswerKey(event, cardEl);
  };
  // Without a pull request, Ready to merge means the app's review vouches for the
  // work; Merge opens Finish on it, where the merge itself is confirmed.
  const localMerge = () =>
    props.lane === 'ready' && !props.task.closingStatus && !taskLeadPr(props.task);
  // The agent declared the work finished (request_finish); a PR's status line covers PR tasks.
  const agentReady = () =>
    !!props.task.finishRequest && !props.task.closingStatus && !taskLeadPr(props.task);
  const openFinish = () => {
    openBeside(props.task);
    setPendingAction({ type: 'finish', taskId: props.task.id });
  };
  // Done: merged with nothing left, so Close is the only step; the dialog still confirms.
  const closable = () => props.lane === 'done' && !props.task.closingStatus;
  const openClose = () => {
    openBeside(props.task);
    setPendingAction({ type: 'close', taskId: props.task.id });
  };
  // Only where the agent is at rest; elsewhere the card already says what it waits on.
  const wrap = () =>
    props.lane === 'stopped' || props.lane === 'pr' || props.lane === 'ready'
      ? taskWrapUp(props.task)
      : undefined;
  const looseEnds = () => wrap()?.looseEnds ?? [];
  // After the merge the label names git state; the recorded items no longer count.
  const looseEndItems = () =>
    looseEnds().length > 0 && !wrap()?.merged ? props.task.finishItems?.items : undefined;
  // The cards themselves wait in the task panel; the board only says they are there.
  const suggestions = () => pendingTaskSuggestions(props.task);
  const menu = createTaskContextMenu({
    task: () => props.task,
    open: () => openBeside(props.task),
    openOnOtherSide: () => openBeside(props.task, true),
  });
  let cardEl: HTMLLIElement | undefined;
  // A card that changes lane is rebuilt in its new lane, and focus on the old
  // one falls to the body; hand it to the new card once that is in place.
  onCleanup(() => {
    if (!cardEl?.contains(document.activeElement)) return;
    const taskId = props.task.id;
    queueMicrotask(() => {
      if (document.activeElement === document.body) focusBoardCard(taskId);
    });
  });
  return (
    <li
      ref={cardEl}
      class={`task-board-card state-${state()}`}
      data-board-card={props.task.id}
      data-board-task-id={props.task.id}
      classList={{
        failed: getPrChecks(taskLeadWatchId(props.task.id))?.overall === 'failure',
        'close-failed': props.task.closingStatus === 'error',
        shown: shown(),
        closing: closing(),
        subtask: !!parentTask(props.task),
      }}
      onContextMenu={(event) => menu.onContextMenu(event)}
      onKeyDown={onCardKeyDown}
    >
      <button
        type="button"
        class="task-board-title"
        aria-current={shown() ? 'true' : undefined}
        title={cardTooltip(props.task, {
          waiting: question() !== null,
          looseEnds: looseEndItems(),
        })}
        onClick={() => openBeside(props.task)}
      >
        <TaskGlyph taskId={props.task.id} checking={spinning()} />
        <span class="task-board-name">{props.task.name}</span>
      </button>
      <CardMeta task={props.task} since={question()?.since ?? activity().since} />
      <TaskLine
        text={activityText()}
        classList={{
          branch: fromAgent() && !closing() && !closeErrorText() && !busy() && !answers(),
          busy: !closing() && !closeErrorText() && !!busy() && !answers(),
          question: !closing() && !closeErrorText() && !!answers(),
        }}
        prUrl={taskLinkedPrUrl(props.task)}
        issueUrl={props.task.githubUrl}
        onQuestionFit={setWhole}
      />
      <Show when={taskLeadPr(props.task)}>
        {(pr) => <TaskPr taskId={props.task.id} watchId={pr().watchId} onFinish={openFinish} />}
      </Show>
      <Show when={props.lane === 'snoozed' && setAsideLabel(props.task)}>
        {(label) => (
          <p class="task-board-ask">
            <span class="task-board-status muted">
              <ClockIcon size={12} />
              <span class="task-board-status-text">{label()}</span>
            </span>
          </p>
        )}
      </Show>
      <Show when={looseEnds().length > 0}>
        <p class="task-board-ask">
          <span class="task-board-status muted">
            <span class="task-board-status-text">Mostly done: {looseEnds().join(' · ')}</span>
          </span>
        </p>
      </Show>
      <Show when={suggestions().length > 0}>
        <p class="task-board-ask">
          <span class="task-board-status muted">
            <span class="task-board-status-text">
              {suggestions().length === 1
                ? '1 suggested task'
                : `${suggestions().length} suggested tasks`}
            </span>
          </span>
        </p>
      </Show>
      <Show when={props.task.closingStatus === 'error'}>
        <CloseFailed task={props.task} />
      </Show>
      <Show when={closable()}>
        <AskRow quiet label="Merged, nothing left" action="Close" onAct={openClose} />
      </Show>
      <Show when={localMerge() || agentReady()}>
        <AskRow
          quiet
          label={agentReady() ? 'Agent: ready to finish' : localMergeLabel(props.task)}
          action="Merge"
          onAct={openFinish}
        />
      </Show>
      <Show when={answers()}>
        {(a) => (
          <CardAnswers
            target={a().target}
            menu={a().menu}
            whole={whole()}
            onPeek={(anchor, reply) => openPromptPeek(props.task.id, anchor, reply)}
          />
        )}
      </Show>
      <Show when={!answers() && ask()}>
        {(action) => (
          <AskRow
            label={stateLabel(props.task, state())}
            action={action()}
            onAct={() => openBeside(props.task)}
          />
        )}
      </Show>
      <menu.Menu />
    </li>
  );
}
