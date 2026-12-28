import { Show } from 'solid-js';
import { docWorkLabel, docWorkState, type DocWorkState } from '../documents/doc-status';
import { documentAgentTaskId } from '../documents/task-id';
import type { TaskAttentionState } from '../store/taskStatus';
import { DocumentIcon } from './icons';
import { StatusDot } from './StatusDot';
import { holdWorking } from '../store/task-board-hold';

/** The task glyph each state borrows: spinner, check, question or failure badge. */
const ATTENTION: Partial<Record<DocWorkState, TaskAttentionState>> = {
  active: 'active',
  review: 'ready',
  needs_input: 'needs_input',
  error: 'error',
};

/** The document's state, its Working held over short pauses between tool calls as a task card's is. */
export function heldDocState(projectId: string): DocWorkState {
  const state = docWorkState(projectId);
  // Every state passes through, so one that ends work (proposals ready, a
  // question) clears the hold instead of leaving it for the next idle to show.
  if (state === 'none') {
    holdWorking(documentAgentTaskId(projectId), 'error');
    return state;
  }
  const held = holdWorking(documentAgentTaskId(projectId), state);
  return held === 'active' ? 'active' : state;
}

/**
 * A document's icon, swapped for a task's status glyph while its agent works
 * or something waits on you, so a document reads the same as a task card.
 */
export function DocStatusGlyph(props: { state: DocWorkState }) {
  const attention = () => ATTENTION[props.state];
  return (
    <Show when={attention()} fallback={<DocumentIcon size={12} />}>
      {(value) => (
        <StatusDot
          status={value() === 'active' ? 'busy' : 'ready'}
          attention={value()}
          size="sm"
          label={docWorkLabel(props.state)}
        />
      )}
    </Show>
  );
}
