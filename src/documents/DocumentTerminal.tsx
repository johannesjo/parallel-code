import { For, Show, createEffect, createSignal, on, onCleanup, untrack } from 'solid-js';
import { store } from '../store/core';
import { effectiveAgentId } from '../store/agent-select';
import { restartAgent } from '../store/agents';
import { setActiveTask } from '../store/navigation';
import {
  borrowTaskTerminal,
  hasTaskTerminal,
  isTaskTerminalBorrowed,
  releaseTaskTerminal,
} from '../lib/task-terminal-host';
import type { Project, Task } from '../store/types';
import {
  documentTaskFor,
  isDocumentTaskStarting,
  queuedDocumentAgentId,
  setDocumentTask,
  startTaskForDocument,
  takeBackDocumentPrompt,
  taskAgentState,
  usableTasks,
} from './document-task';
import { activeDocumentPath } from './store';
import { documentAgentTaskId } from './task-id';

interface DocumentTerminalProps {
  project: Project;
  /** The rail is open on the Terminal tab. */
  visible: boolean;
}

/**
 * The Terminal tab: the terminal of the task the document belongs to, moved
 * here while the tab is up, or a list to pick that task from.
 */
export function DocumentTerminal(props: DocumentTerminalProps) {
  // Keyed so children get the task record itself; closing a task then
  // disposes the pane, which hands the terminal back.
  return (
    <Show
      when={documentTaskFor(props.project)}
      keyed
      fallback={<TaskPicker project={props.project} />}
    >
      {(task) => <BorrowedTerminal task={task} project={props.project} visible={props.visible} />}
    </Show>
  );
}

function TaskPicker(props: { project: Project }) {
  return (
    <div class="docws-task-picker">
      <p class="docws-empty">Pick the task whose terminal this document uses</p>
      <For each={usableTasks()} fallback={<p class="docws-empty">No open task has an agent.</p>}>
        {(task) => (
          <button
            type="button"
            class="docws-btn docws-task-pick"
            title={`${task.name} · ${taskAgentLine(task)}`}
            onClick={() => setDocumentTask(props.project.id, task.id)}
          >
            <span>{task.name}</span>
            <span class="docws-task-state">{taskAgentLine(task)}</span>
          </button>
        )}
      </For>
      {/* Creating a worktree can take seconds; the button says so in place rather than look idle. */}
      <button
        type="button"
        class="docws-btn docws-task-start"
        disabled={isDocumentTaskStarting(props.project.id)}
        aria-busy={isDocumentTaskStarting(props.project.id)}
        onClick={() => startTaskForDocument(props.project)}
      >
        <Show when={isDocumentTaskStarting(props.project.id)} fallback="Start a task here">
          <span class="inline-spinner" aria-hidden="true" />
          Setting up a task…
        </Show>
      </button>
    </div>
  );
}

function agentName(id: string | null): string {
  return (id && store.agents[id]?.def.name) || 'The agent';
}

function taskAgentLine(task: Task): string {
  return `${agentName(effectiveAgentId(task))} · ${taskAgentState(task)}`;
}

function BorrowedTerminal(props: { task: Task; project: Project; visible: boolean }) {
  let host: HTMLDivElement | undefined;
  // "Open task" leaves the terminal with the task until the document is the active view again.
  const [away, setAway] = createSignal(false);
  const fileName = () =>
    (props.project.quickEditSource ?? activeDocumentPath() ?? props.project.documentPath ?? '')
      .split(/[\\/]/)
      .pop();

  createEffect(() => {
    const wanted = props.visible && !away();
    const label = fileName() || props.project.name;
    if (wanted && host && hasTaskTerminal(props.task.id))
      borrowTaskTerminal(props.task.id, host, label);
    else if (untrack(() => isTaskTerminalBorrowed(props.task.id))) releaseTaskTerminal();
  });
  onCleanup(() => {
    if (isTaskTerminalBorrowed(props.task.id)) releaseTaskTerminal();
  });
  createEffect(
    on(
      () => store.activeTaskId === documentAgentTaskId(props.project.id),
      (documentActive) => {
        if (documentActive) setAway(false);
      },
    ),
  );

  function openTask() {
    setAway(true);
    setActiveTask(props.task.id);
  }

  return (
    <div class="docws-borrowed">
      <div class="docws-borrowed-head">
        <span class="docws-borrowed-name" title={props.task.name}>
          {props.task.name}
        </span>
        <span class="docws-task-state" title={taskAgentLine(props.task)}>
          {taskAgentState(props.task)}
        </span>
        <button type="button" class="docws-btn docws-btn-sm" onClick={openTask}>
          Open task
        </button>
      </div>
      <div class="docws-borrowed-term" ref={host} />
      <QueuedInstruction task={props.task} />
    </div>
  );
}

/** What the document sent that the agent has not taken yet, with the way to withdraw it. */
function QueuedInstruction(props: { task: Task }) {
  return (
    <Show when={queuedDocumentAgentId(props.task)} keyed>
      {(id) => {
        const state = () => taskAgentState(props.task, id);
        const label = () => {
          const name = agentName(id);
          switch (state()) {
            case 'unsent input':
              return `Send or cancel the unsent input in ${name} first`;
            case 'pick a session':
              return `Pick a session in ${name} first`;
            case 'exited':
              return `${name} has exited`;
            default:
              return `Waiting to send, when ${name} is ready`;
          }
        };
        return (
          <div class="docws-queued" role="status">
            <span>{label()}</span>
            <Show when={state() === 'exited'}>
              <button
                type="button"
                class="docws-btn docws-btn-sm"
                onClick={() => restartAgent(id, true)}
              >
                Restart agent
              </button>
            </Show>
            <button
              type="button"
              class="docws-btn docws-btn-sm"
              onClick={() => takeBackDocumentPrompt(props.task)}
            >
              Take back
            </button>
          </div>
        );
      }}
    </Show>
  );
}
