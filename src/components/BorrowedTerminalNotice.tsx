import { Show } from 'solid-js';
import { releaseTaskTerminal, terminalBorrow } from '../lib/task-terminal-host';
import { closeRail } from '../documents/workspace-ui';

/**
 * Stands in for a task's terminal while the document workspace has it on loan.
 * "Show here" takes it back and closes the panel, so it does not ask for the
 * terminal again straight away.
 */
export function BorrowedTerminalNotice(props: { taskId: string }) {
  const label = () => {
    const loan = terminalBorrow();
    return loan?.taskId === props.taskId ? loan.label : null;
  };
  return (
    <Show when={label()}>
      {(name) => (
        <div class="borrowed-terminal-notice">
          <span class="docws-empty">Terminal shown in {name()}</span>
          <button
            type="button"
            class="docws-btn docws-btn-sm"
            onClick={() => {
              releaseTaskTerminal();
              closeRail();
            }}
          >
            Show here
          </button>
        </div>
      )}
    </Show>
  );
}
