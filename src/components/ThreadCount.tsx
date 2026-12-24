// The line under Project chat's title: what waits for the user and what runs, always there and
// always one line. It leads to the Open tasks list, or unfolds it over the chat where no page
// has a place for it.

import { Show } from 'solid-js';
import {
  closeThreadSheet,
  showThreads,
  threadSheetOpen,
  threadsHavePlace,
} from '../store/thread-sheet';
import {
  createWaitingThreads,
  needYouLabel,
  otherCounts,
  type MemoryCounts,
} from '../store/waiting-threads';
import { ChevronDownIcon } from './icons';
import { memoryProposals } from './ProjectMemoryCards';
import type { ProjectMemory } from './MemoryPanel';

export const THREAD_SHEET_ID = 'project-chat-threads';

export function memoryCounts(memory: ProjectMemory): MemoryCounts {
  return { proposed: memoryProposals(memory).length, unreadable: !!memory.view.error };
}

export function ThreadCount(props: { projectId: string; memory: ProjectMemory }) {
  const { counts } = createWaitingThreads(
    () => props.projectId,
    () => memoryCounts(props.memory),
  );
  const open = () => threadSheetOpen(props.projectId);
  const unfolds = () => !threadsHavePlace(props.projectId);
  const needs = () => (counts().needYou ? needYouLabel(counts().needYou) : '');
  return (
    <>
      <button
        type="button"
        class="thread-count"
        aria-expanded={unfolds() ? open() : undefined}
        aria-controls={unfolds() && open() ? THREAD_SHEET_ID : undefined}
        title={
          unfolds()
            ? open()
              ? 'Fold the list of tasks and proposals (Escape)'
              : 'Show the tasks and proposals over the chat'
            : 'Go to the tasks and proposals beside the chat'
        }
        onClick={() => showThreads(props.projectId)}
        on:keydown={(event) => {
          if (event.key !== 'Escape' || !open()) return;
          event.preventDefault();
          event.stopPropagation();
          closeThreadSheet();
        }}
      >
        <span class="thread-count-text">
          <Show when={needs()}>
            <span class="thread-count-needs">{needs()}</span>
          </Show>
          {(needs() ? [''] : []).concat(otherCounts(counts())).join(' · ')}
        </span>
        <Show when={unfolds()}>
          <span class="thread-count-chevron" classList={{ open: open() }}>
            <ChevronDownIcon size={12} />
          </span>
        </Show>
      </button>
      {/* Only what needs the user is worth interrupting for; the rest is read on demand. */}
      <span class="dialog-sr-only" role="status">
        {needs() && `Project chat: ${needs()}`}
      </span>
    </>
  );
}
