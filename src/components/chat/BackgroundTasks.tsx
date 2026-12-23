import { For } from 'solid-js';
import type { ChatBackgroundTask } from '../../../electron/shared/agent-chat-types';
import { ChevronRightIcon } from '../icons';

const kindNames: Record<ChatBackgroundTask['kind'], [string, string]> = {
  shell: ['shell', 'shells'],
  agent: ['agent', 'agents'],
  workflow: ['workflow', 'workflows'],
  task: ['task', 'tasks'],
};

/** How many of each kind run, such as "2 shells, 1 agent", in the order they first appear. */
function countByKind(tasks: readonly ChatBackgroundTask[]): string {
  const counts = new Map<ChatBackgroundTask['kind'], number>();
  for (const task of tasks) counts.set(task.kind, (counts.get(task.kind) ?? 0) + 1);
  return [...counts]
    .map(([kind, count]) => `${count} ${kindNames[kind][count === 1 ? 0 : 1]}`)
    .join(', ');
}

/**
 * The shells, sub-agents and workflows the agent left running, folded into one quiet
 * line above the composer, the way terminal agents list them under their prompt.
 */
export function BackgroundTasks(props: { tasks: readonly ChatBackgroundTask[] }) {
  return (
    <details class="chat-plan chat-background">
      <summary>
        <ChevronRightIcon size={14} />
        <span class="chat-plan-label">Background</span>
        <span class="chat-plan-count"> · {countByKind(props.tasks)}</span>
      </summary>
      <ul>
        <For each={props.tasks}>
          {(task) => (
            <li>
              <span class="chat-background-kind">
                {/* A colon, not just the column gap, so screen readers keep the words apart;
                    the trailing space collapses on screen. */}
                {`${kindNames[task.kind][0].replace(/^./, (c) => c.toUpperCase())}: `}
              </span>
              {task.label}
            </li>
          )}
        </For>
      </ul>
    </details>
  );
}
