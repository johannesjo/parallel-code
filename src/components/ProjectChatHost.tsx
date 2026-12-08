import './project-chat.css';
import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { setStore, store } from '../store/core';
import {
  hostedProjectChatIds,
  offerProjectChatSlot,
  projectChatKeptRunning,
  projectChatSlot,
} from '../store/project-chat-host';
import { AgentPaneFallback } from './GitHubAgentPane';
import { HiddenAgentPane } from './HiddenAgentPane';
import { ProjectChatTray } from './ProjectChatTray';

/**
 * In the app root: the one owner of every Project chat terminal. Each renders
 * into the slot Plan's chat pane offers or, kept running, into an off-screen
 * holder; see `src/store/project-chat-host.ts`.
 */
export function ProjectChatHost() {
  return (
    // Inert: a control that shows itself with `visibility` must not take focus off screen.
    <div class="project-chat-holders" aria-hidden="true" inert>
      <For each={hostedProjectChatIds()}>{(id) => <HostedProjectChat projectId={id} />}</For>
    </div>
  );
}

function HostedProjectChat(props: { projectId: string }) {
  const projectId = untrack(() => props.projectId);
  let holder: HTMLDivElement | undefined;
  const [placed, setPlaced] = createSignal<HTMLElement>();
  // Built once and moved, not a portal: Solid delivers a portal's events to
  // its owner, so Plan's own handlers, such as Escape, would miss them.
  const body = (
    <div class="project-chat-body">
      {/* Keyed: a new place remounts the terminal, which re-attaches to the session. */}
      <Show when={placed()} keyed>
        {(place) => <ProjectChatBody projectId={projectId} onScreen={place !== holder} />}
      </Show>
    </div>
  ) as HTMLDivElement;
  createEffect(() => {
    const place =
      projectChatSlot(projectId) ?? (projectChatKeptRunning(projectId) ? holder : undefined);
    // Moved before the terminal mounts, so it mounts into the document.
    if (place) place.appendChild(body);
    else body.remove();
    setPlaced(place);
  });
  onCleanup(() => body.remove());
  return <div ref={holder} class="project-chat-holder" />;
}

function ProjectChatBody(props: { projectId: string; onScreen: boolean }) {
  const taskId = kanbanAgentTaskId(untrack(() => props.projectId));
  return (
    <HiddenAgentPane
      task={store.tasks[taskId]}
      visible={props.onScreen}
      fallback={<AgentPaneFallback />}
      onSelectAgent={(agentId) => setStore('tasks', taskId, 'selectedAgentId', agentId)}
      beforePrompt={<ProjectChatTray projectId={props.projectId} />}
    />
  );
}

/** Plan's chat pane body: offers the host this place for the project's terminal. */
export function ProjectChatSlot(props: { projectId: string }) {
  let el: HTMLDivElement | undefined;
  onMount(() => {
    if (el) onCleanup(offerProjectChatSlot(props.projectId, el));
  });
  return <div ref={el} class="project-chat-slot" />;
}
