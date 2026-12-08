import { kanbanAgentTaskId } from '../documents/task-id';
import { confirm } from '../lib/dialog';
import { errMessage } from '../lib/log';
import type { ProjectChatSetting } from '../lib/project-chat';
import { triggerFocus } from '../store/focused-panel';
import { prefillKanbanPlanPrompt } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import {
  projectChatSettings,
  setProjectChatConfirmTasks,
  setProjectChatSetting,
} from '../store/project-chat';
import { freshProjectChatBlocker } from '../store/project-chat-fresh';
import {
  skipHandover,
  startFreshProjectChatWithHandover,
  writingHandover,
} from '../store/project-chat-fresh-handover';
import type { Project } from '../store/types';
import { MoreMenu, type MoreMenuItem } from './chat/MoreMenu';
import { KebabIcon } from './icons';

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

/** Project chat's own menu, beside its title: its per-project choices and actions. */
export function ProjectChatMenu(props: { project: Project }) {
  const setting = (key: ProjectChatSetting, label: string, title: string): MoreMenuItem => ({
    label,
    title,
    checked: projectChatSettings(props.project.id)[key] === true,
    toggle: true,
    run: () =>
      setProjectChatSetting(
        props.project.id,
        key,
        projectChatSettings(props.project.id)[key] !== true,
      ),
  });
  const items = (): MoreMenuItem[] => [
    {
      label: 'Plan a goal…',
      title:
        'Puts a planning prompt in the prompt box to fill in with your goal; a draft there is kept',
      run: () => planGoal(props.project),
    },
    setting(
      'autoSendReports',
      'Send task reports automatically',
      'Reports on the tasks Project chat follows go to it on their own, when it is idle; otherwise they wait above its prompt box for you to send',
    ),
    setting(
      'keepRunning',
      'Keep Project chat running',
      'Starts it with the app and restarts it after it exits, so reports and scheduled prompts reach it while neither Plan nor the project page shows it',
    ),
    {
      label: 'Confirm tasks before they start',
      title:
        'Tasks Project chat creates wait as cards above its prompt box until you start, edit or dismiss them',
      checked: projectChatSettings(props.project.id).confirmTasks !== false,
      toggle: true,
      run: () => {
        const on = projectChatSettings(props.project.id).confirmTasks === false;
        setProjectChatConfirmTasks(props.project.id, on).catch((error: unknown) =>
          showNotification(`Could not change confirming tasks: ${errMessage(error)}`, {
            durationMs: NOTIFICATION_ERROR_MS,
          }),
        );
      },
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
  ];
  return (
    <MoreMenu
      class="github-agent-menu"
      label="Project chat menu"
      icon={<KebabIcon size={14} />}
      iconOnly
      items={items()}
    />
  );
}
