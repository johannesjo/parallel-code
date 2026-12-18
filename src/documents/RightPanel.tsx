import { Show } from 'solid-js';
import type { Project } from '../store/types';
import { closeRail, workspaceUi } from './workspace-ui';
import { CommentsPanel } from './CommentsPanel';
import { DocumentTerminal } from './DocumentTerminal';
import { HistoryPanel } from './HistoryPanel';

interface RightPanelProps {
  project: Project;
  visible?: boolean;
}

/**
 * The side panel: the document's comments, its task's terminal or its history,
 * whichever the header's toggles picked. The terminal stays mounted behind
 * the others: a remount replays the whole scrollback.
 */
export function RightPanel(props: RightPanelProps) {
  /** Escape closes the panel and hands the focus back to the toggle that opened it. */
  function onKeyDown(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (e.key !== 'Escape' || e.defaultPrevented || !(e.target instanceof Element)) return;
    // The agent in the terminal, and the message typed to it, keep their own Escape.
    if (e.target.closest('textarea')) return;
    if (workspaceUi.railTab === 'terminal' && e.target.closest('.xterm, input')) return;
    e.preventDefault();
    e.currentTarget
      .closest('.docws-workspace')
      ?.querySelector<HTMLElement>(`[data-rail-toggle="${workspaceUi.railTab}"]`)
      ?.focus({ preventScroll: true });
    closeRail();
  }

  return (
    <aside
      class="docws-rail"
      aria-label="Comments, agent and history"
      inert={props.visible === false}
      onKeyDown={onKeyDown}
    >
      <div class="docws-agent-tab" classList={{ 'is-hidden': workspaceUi.railTab !== 'terminal' }}>
        <DocumentTerminal
          project={props.project}
          visible={props.visible !== false && workspaceUi.railTab === 'terminal'}
        />
      </div>
      <Show when={workspaceUi.railTab === 'history'}>
        <HistoryPanel project={props.project} />
      </Show>
      <Show when={workspaceUi.railTab === 'comments'}>
        <CommentsPanel project={props.project} />
      </Show>
    </aside>
  );
}
