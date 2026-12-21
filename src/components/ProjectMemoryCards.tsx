// What the project's agents proposed to remember, decided beside Project chat
// instead of on a tab the user has to visit. Each one takes its own click:
// a saved entry reaches every new task, so a wrong one is costly.

import { For, Show, createSignal } from 'solid-js';
import type { MemoryEntry } from '../../electron/shared/memory';
import { errMessage } from '../lib/log';
import {
  acceptProposals,
  bumpMemoryRevision,
  changeMemory,
  memoryInPrompts,
} from '../store/memory';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { openProjectTab } from '../store/project-tab';
import {
  fromProjectChat,
  kindLabel,
  replacedLabel,
  sourceLabel,
  type ProjectMemory,
} from './MemoryPanel';

export function memoryProposals(memory: ProjectMemory): MemoryEntry[] {
  return (memory.current()?.entries ?? []).filter((entry) => entry.status === 'proposed');
}

/** Stands in for the cards when the memory cannot be read; they would seem decided otherwise. */
export function MemoryReadError(props: { memory: ProjectMemory }) {
  return (
    <Show when={props.memory.view.error}>
      <article class="task-suggestion" aria-label="Project memory">
        <div class="project-chat-memory-text">
          Could not read the project memory: {errMessage(props.memory.view.error)}
        </div>
        <div class="task-suggestion-actions">
          <button type="button" onClick={() => props.memory.refetch()}>
            Try again
          </button>
        </div>
      </article>
    </Show>
  );
}

function MemoryProposalCard(props: {
  projectId: string;
  entry: MemoryEntry;
  /** Labels of the entries saving it replaces. */
  replaces: string[];
}) {
  const [busy, setBusy] = createSignal(false);
  const label = () => `${kindLabel[props.entry.kind]} to remember · ${sourceLabel(props.entry)}`;

  // Stays busy once it worked: the card leaves when the memory reloads.
  async function decide(action: 'save' | 'dismiss') {
    const { id, summary } = props.entry;
    setBusy(true);
    try {
      if (action === 'save') {
        const accepted = await acceptProposals(props.projectId, [id]);
        if (accepted.length)
          showNotification(`Saved to project memory: ${summary}`, { tone: 'success' });
        else {
          // Decided elsewhere, and this card has not heard of it: reload, so it leaves.
          bumpMemoryRevision();
          showNotification(`Already decided in project memory: ${summary}`);
        }
      } else await changeMemory(props.projectId, { action: 'dismiss', id });
    } catch (error) {
      setBusy(false);
      showNotification(`Project memory did not change: ${errMessage(error)}`, {
        durationMs: NOTIFICATION_ERROR_MS,
      });
    }
  }

  return (
    <article class="task-suggestion" aria-label={`Proposed memory: ${props.entry.summary}`}>
      <div class="task-suggestion-label" title={label()}>
        {label()}
      </div>
      <div class="project-chat-memory-text">{props.entry.text}</div>
      <Show when={props.replaces.length > 0}>
        <p class="task-suggestion-tldr">Replaces: {props.replaces.join('; ')}</p>
      </Show>
      <div class="task-suggestion-actions">
        <button
          type="button"
          class="task-suggestion-start"
          disabled={busy()}
          title={
            memoryInPrompts(props.projectId)
              ? 'Saves this to the project memory, which every new task starts with'
              : 'Saves this to the project memory'
          }
          onClick={() => void decide('save')}
        >
          Save
        </button>
        <button
          type="button"
          disabled={busy()}
          title="Opens the Memory tab, where you can change it before saving"
          onClick={() => openProjectTab(props.projectId, 'memory')}
        >
          Edit
        </button>
        <button
          type="button"
          class="task-suggestion-dismiss"
          disabled={busy()}
          onClick={() => void decide('dismiss')}
        >
          Dismiss
        </button>
      </div>
    </article>
  );
}

/** One card per proposal in the project's memory: Project chat's own, or those of its tasks. */
export function MemoryProposalCards(props: {
  projectId: string;
  memory: ProjectMemory;
  from: 'project-chat' | 'tasks';
}) {
  const proposals = () =>
    memoryProposals(props.memory).filter(
      (entry) => fromProjectChat(entry) === (props.from === 'project-chat'),
    );
  const replaces = (entry: MemoryEntry) =>
    (entry.supersedes ?? []).map((id) =>
      replacedLabel(props.memory.current()?.entries.find((e) => e.id === id)),
    );
  return (
    <For each={proposals()}>
      {(entry) => (
        <MemoryProposalCard projectId={props.projectId} entry={entry} replaces={replaces(entry)} />
      )}
    </For>
  );
}
