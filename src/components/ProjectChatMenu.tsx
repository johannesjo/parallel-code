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
import { freshProjectChatBlocker, startFreshProjectChat } from '../store/project-chat-fresh';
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
    'This ends Project chat’s session, even mid-turn, and starts a new one. Its first prompt is a brief from the app: the tasks it follows, its proposals still waiting for you, the reports it has not seen, and the project memory. The old conversation stays in the session history.',
    { title: 'Start a fresh Project chat?', okLabel: 'Start fresh' },
  );
  if (!ok) return;
  const refused = startFreshProjectChat(projectId);
  if (refused) showNotification(refused, { durationMs: NOTIFICATION_ERROR_MS });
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
      checked: projectChatSettings(props.project.id).confirmTasks === true,
      toggle: true,
      run: () => {
        const on = projectChatSettings(props.project.id).confirmTasks !== true;
        setProjectChatConfirmTasks(props.project.id, on).catch((error: unknown) =>
          showNotification(`Could not change confirming tasks: ${errMessage(error)}`, {
            durationMs: NOTIFICATION_ERROR_MS,
          }),
        );
      },
    },
    {
      label: 'Fresh Project chat…',
      title:
        'Ends this session and starts a new one with a brief of the tasks it follows and the reports it has not seen',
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
