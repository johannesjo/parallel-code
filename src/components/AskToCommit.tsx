import { Show, createSignal, type JSX } from 'solid-js';
import { errMessage } from '../lib/log';
import { theme } from '../lib/theme';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { babysitAgentBlocker } from '../store/pr-babysit';
import { sendPrompt } from '../store/tasks';
import type { Task } from '../store/types';
import { buttonStyle } from './MergeConflictBanner';
import { SparkleIcon } from './icons';

export const COMMIT_PROMPT =
  'Commit your changes on this branch with a short, clear message. Do not push.';

/**
 * The way on when a task's work is not committed: agents such as Claude Code
 * commit only when asked. Closes the dialog, so the user sees the agent do it.
 * `children` are the other ways on, beside it.
 */
export function AskToCommit(props: { task: Task; onDone: () => void; children?: JSX.Element }) {
  const [sending, setSending] = createSignal(false);
  const agentName = () => {
    const id = props.task.agentIds[0];
    return (id && store.agents[id]?.def?.name) || 'the agent';
  };
  const blocker = () => babysitAgentBlocker(props.task.id);

  const send = async () => {
    const { id: taskId, agentIds } = props.task;
    const agentId = agentIds[0];
    const name = agentName();
    if (!agentId || sending() || blocker()) return;
    setSending(true);
    props.onDone();
    try {
      await sendPrompt(taskId, agentId, COMMIT_PROMPT, { appPrompt: true, stopOnQuestion: true });
    } catch (err) {
      showNotification(`Could not ask ${name} to commit: ${errMessage(err)}`, { tone: 'error' });
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '8px',
        'margin-top': '8px',
      }}
    >
      <Show when={props.task.agentIds[0]}>
        <button
          class="btn-with-icon"
          type="button"
          disabled={sending() || !!blocker()}
          onClick={() => void send()}
          title={`Close the dialog and ask ${agentName()} to commit`}
          style={buttonStyle(true, sending() || !!blocker())}
        >
          <SparkleIcon size={12} />
          Ask {agentName()} to commit
        </button>
      </Show>
      {props.children}
      <Show when={props.task.agentIds[0]}>
        {/* Two lines are no taller than the buttons, so a blocker that comes or goes moves nothing. */}
        <span
          role="status"
          style={{
            flex: '1',
            'min-width': '100px',
            color: theme.fgMuted,
            'font-size': '12px',
            'line-height': '13px',
          }}
        >
          {blocker() ? `${blocker()}.` : ''}
        </span>
      </Show>
    </div>
  );
}
