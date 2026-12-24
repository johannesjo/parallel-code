import './project-chat.css';
import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  untrack,
  type JSX,
} from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { setStore, store } from '../store/core';
import {
  hostedProjectChatIds,
  offerProjectChatSlot,
  projectChatKeptRunning,
  projectChatSlot,
} from '../store/project-chat-host';
import type { Project } from '../store/types';
import { CrashBoundary } from './CrashBoundary';
import { AgentPaneFallback, GitHubAgentPane, type AgentPaneState } from './GitHubAgentPane';
import { HiddenAgentPane } from './HiddenAgentPane';
import { createProjectMemory } from './MemoryPanel';
import { ProjectChatHandoverStatus, ProjectChatMenu } from './ProjectChatMenu';
import { writingHandover } from '../store/project-chat-fresh-handover';
import { ProjectChatTray } from './ProjectChatTray';
import { ProjectCatchUp } from './ProjectCatchUp';
import { ThreadCount } from './ThreadCount';
import { ThreadSheet } from './ThreadSheet';

/**
 * In the app root: the one owner of every Project chat terminal. Each renders
 * into the slot a chat pane offers (on Plan or the project page) or, kept running, into an off-screen
 * holder; see `src/store/project-chat-host.ts`.
 */
export function ProjectChatHost(props: { focused: boolean }) {
  return (
    // Inert: a control that shows itself with `visibility` must not take focus off screen.
    <div class="project-chat-holders" aria-hidden="true" inert>
      <For each={hostedProjectChatIds()}>
        {(id) => <HostedProjectChat projectId={id} focused={props.focused} />}
      </For>
    </div>
  );
}

function HostedProjectChat(props: { projectId: string; focused: boolean }) {
  const projectId = untrack(() => props.projectId);
  let holder: HTMLDivElement | undefined;
  const [placed, setPlaced] = createSignal<HTMLElement>();
  // Built once and moved, not a portal: Solid delivers a portal's events to
  // its owner, so Plan's own handlers, such as Escape, would miss them.
  const body = (
    <div class="project-chat-body">
      <CrashBoundary name="Project chat">
        <Show when={placed() && placed() !== holder}>
          <ProjectCatchUp projectId={projectId} focused={props.focused} />
        </Show>
        {/* Keyed: a new place remounts the terminal, which re-attaches to the session. */}
        <Show when={placed()} keyed>
          {(place) => <ProjectChatBody projectId={projectId} onScreen={place !== holder} />}
        </Show>
      </CrashBoundary>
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

/** Project chat's pane, beside Plan's board, on the project page and in the Board's panel. */
export function ProjectChatPane(props: {
  project: Project;
  agentPane: AgentPaneState;
  /** Names the project where the page around the pane does not. */
  title?: string;
  /** Follows the count of what needs the user, such as a way to Plan. */
  beside?: JSX.Element;
}) {
  const projectId = untrack(() => props.project.id);
  const memory = createProjectMemory(() => props.project);
  return (
    <GitHubAgentPane
      project={props.project}
      agentPane={props.agentPane}
      taskId={kanbanAgentTaskId(projectId)}
      label="Project chat"
      title={props.title ?? 'Project chat'}
      actions={<ProjectChatMenu project={props.project} />}
      body={
        <div class="project-chat-area">
          <ProjectChatSlot projectId={projectId} />
          <ThreadSheet projectId={projectId} memory={memory} />
        </div>
      }
      hint={
        // Stacked over the hidden count, so the header keeps its height.
        <span class="project-chat-hint">
          <span
            class="project-chat-count"
            style={{ visibility: writingHandover(projectId) ? 'hidden' : 'visible' }}
          >
            <ThreadCount projectId={projectId} memory={memory} />
            {props.beside}
          </span>
          <Show when={writingHandover(projectId)}>
            <ProjectChatHandoverStatus projectId={projectId} />
          </Show>
        </span>
      }
    />
  );
}

/** A chat pane's body: offers the host this place for the project's terminal. */
export function ProjectChatSlot(props: { projectId: string }) {
  let el: HTMLDivElement | undefined;
  onMount(() => {
    if (el) onCleanup(offerProjectChatSlot(props.projectId, el));
  });
  return <div ref={el} class="project-chat-slot" />;
}
