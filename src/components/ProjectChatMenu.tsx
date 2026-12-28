import { Show, createSignal } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { confirm } from '../lib/dialog';
import { store } from '../store/core';
import { triggerFocus } from '../store/focused-panel';
import { prefillKanbanPlanPrompt } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { freshProjectChatBlocker } from '../store/project-chat-fresh';
import {
  skipHandover,
  startFreshProjectChatWithHandover,
  writingHandover,
} from '../store/project-chat-fresh-handover';
import { openProjectChatSettings } from '../store/project-chat-settings-dialog';
import { setUpProject } from '../store/project-setup';
import type { Project } from '../store/types';
import { MoreMenu, type MoreMenuItem } from './chat/MoreMenu';
import { KebabIcon } from './icons';
import { MCPLogDialog } from './MCPLogDialog';
import { confirmUnlinkProjectChat, UNLINK_PROJECT_CHAT_TITLE } from './unlink-project-chat';

function planGoal(project: Project): void {
  prefillKanbanPlanPrompt(project);
  queueMicrotask(() => triggerFocus(`${kanbanAgentTaskId(project.id)}:prompt`));
}

/** Says why first, so the user is not asked for a start that would be refused. */
async function startFresh(projectId: string): Promise<void> {
  const blocked = freshProjectChatBlocker(projectId);
  if (blocked) {
    showNotification(blocked, { durationMs: NOTIFICATION_ERROR_MS });
    return;
  }
  const ok = await confirm(
    'If Project chat is idle, it first writes a handover note of what only its conversation holds, such as open commitments and instructions you gave it; you can skip the wait. Then its session ends, even mid-turn, and a new one starts. Its first prompt is a brief from the app: the tasks it follows, its proposals still waiting for you, the reports it has not seen, the handover note, and the project memory. The old conversation stays in the session history.',
    { title: 'Start a fresh Project chat?', okLabel: 'Start fresh' },
  );
  if (!ok) return;
  const outcome = await startFreshProjectChatWithHandover(projectId);
  if (outcome.refused) showNotification(outcome.refused, { durationMs: NOTIFICATION_ERROR_MS });
  else if (outcome.withoutNote)
    showNotification(`Started fresh without a handover note: ${outcome.withoutNote}.`);
}

/** In the pane header's hint line while the old session writes its note, so nothing below moves. */
export function ProjectChatHandoverStatus(props: { projectId: string }) {
  return (
    <span role="status">
      Writing handover note…{' '}
      <button
        type="button"
        class="project-chat-handover-skip"
        onClick={() => skipHandover(props.projectId)}
      >
        Fresh without handover
      </button>
    </span>
  );
}

/** Project chat's own menu, beside its title: what you do with it, and its settings. */
export function ProjectChatMenu(props: { project: Project }) {
  const [logsOpen, setLogsOpen] = createSignal(false);
  const items = (): MoreMenuItem[] => [
    {
      label: 'Plan a goal…',
      title:
        'Puts a planning prompt in the prompt box to fill in with your goal; a draft there is kept',
      run: () => planGoal(props.project),
    },
    {
      label: 'Set up this project',
      title:
        'Project chat reads the repository, then proposes a goal, rules, first tasks and schedules; nothing starts before you answer',
      run: () => setUpProject(props.project.id),
    },
    writingHandover(props.project.id)
      ? {
          label: 'Fresh without handover',
          title: 'Stops waiting for the handover note and starts the new session now',
          run: () => skipHandover(props.project.id),
        }
      : {
          label: 'Fresh Project chat…',
          title:
            'Asks for a handover note, then ends this session and starts a new one with a brief of the tasks it follows, the reports it has not seen and the note',
          run: () => void startFresh(props.project.id),
        },
    {
      label: 'Project chat settings…',
      title: 'What it may do without asking you, how it runs, and its models',
      separator: true,
      run: () => openProjectChatSettings(props.project.id),
    },
    {
      label: 'Unlink Project chat…',
      title: UNLINK_PROJECT_CHAT_TITLE,
      run: () => void confirmUnlinkProjectChat(props.project),
    },
    ...(store.verboseLogging ? [{ label: 'MCP logs', run: () => setLogsOpen(true) }] : []),
  ];
  return (
    <>
      <MoreMenu
        class="github-agent-menu"
        label="Project chat menu"
        icon={<KebabIcon size={14} />}
        iconOnly
        items={items()}
      />
      <Show when={logsOpen()}>
        <MCPLogDialog onClose={() => setLogsOpen(false)} />
      </Show>
    </>
  );
}
