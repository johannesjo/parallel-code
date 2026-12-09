import { createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { threadReplacesPage } from '../store/project-thread-view';
import type { Project } from '../store/types';
import type { AgentPaneState } from './GitHubAgentPane';
import { ProjectChatPane } from './ProjectChatHost';
import { ResizablePanel, type PanelChild } from './ResizablePanel';

// The project page has no way to close Project chat: it is the chat's home.
const ALWAYS_OPEN: AgentPaneState = { open: () => true, setOpen: () => undefined };

// Narrower than this, the page beside the chat's default width would be
// cramped, and soon overflow; the chat moves below the page instead.
const STACK_BELOW_PX = 780;

/**
 * The project page with its Project chat on the left. Side by side, the chat's column
 * shares Plan's saved width, so moving between the two pages leaves it where
 * it was. Stacked, its height is saved on its own, so it leaves that width be.
 */
export function ProjectPageSplit(props: { project: Project; page: () => JSX.Element }) {
  const [narrow, setNarrow] = createSignal(false);
  // With a task open in its place the page is hidden, and the chat is all that
  // is left; stacking would only reorder the panels and drop the chat's divider.
  const stacked = () => narrow() && !threadReplacesPage();
  let shell: HTMLDivElement | undefined;
  onMount(() => {
    if (!shell || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < STACK_BELOW_PX),
    );
    observer.observe(shell);
    onCleanup(() => observer.disconnect());
  });
  // Built by ResizablePanel when the cell mounts, as Plan's board is.
  const page: PanelChild = { id: 'page', minSize: 240, content: () => props.page() };
  const chat: PanelChild = {
    id: 'agent',
    minSize: 280,
    defaultSize: 420,
    resizeLabel: 'Resize Project chat pane',
    content: () => (
      <ProjectChatPane
        project={props.project}
        agentPane={ALWAYS_OPEN}
        hint="Plans with you, keeps the project's memory, and starts and follows its tasks."
      />
    ),
  };
  return (
    <div
      class="project-page-split"
      // A task open beside the chat takes the page's place: see project-chat.css.
      classList={{ stacked: stacked(), 'thread-open': threadReplacesPage() }}
      ref={shell}
    >
      {/* The same children, only reordered, so switching keeps the chat's terminal.
          Stacked, the page comes first so its header stays at the top. */}
      <ResizablePanel
        direction={stacked() ? 'vertical' : 'horizontal'}
        persistKey={stacked() ? 'project-page-stacked' : 'kanban-agent'}
        class="github-page"
        absorberIds={['page']}
        children={stacked() ? [page, chat] : [chat, page]}
      />
    </div>
  );
}
