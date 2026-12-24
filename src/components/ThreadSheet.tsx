import { Show } from 'solid-js';
import { closeThreadSheet, threadSheetOpen } from '../store/thread-sheet';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreadList } from './ProjectThreadList';
import { THREAD_SHEET_ID } from './ThreadCount';

/**
 * The Open tasks list, unfolded over the conversation from the count in the chat's header. It
 * lies over the chat, so the terminal behind keeps its size.
 */
export function ThreadSheet(props: { projectId: string; memory: ProjectMemory }) {
  let sheet: HTMLElement | undefined;
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // Handled: the page's own Escape would close the panel around it as well.
    event.preventDefault();
    event.stopPropagation();
    const count = sheet?.closest('.github-agent')?.querySelector<HTMLElement>('.thread-count');
    closeThreadSheet();
    count?.focus();
  }
  return (
    <Show when={threadSheetOpen(props.projectId)}>
      <section
        ref={sheet}
        id={THREAD_SHEET_ID}
        class="thread-sheet"
        aria-label="Open tasks"
        on:keydown={onKeyDown}
      >
        <ProjectThreadList projectId={props.projectId} memory={props.memory} watching />
      </section>
    </Show>
  );
}
