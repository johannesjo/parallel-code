import { kanbanAgentTaskId } from '../documents/task-id';
import { triggerFocus } from '../store/focused-panel';
import { prefillKanbanPlanPrompt } from '../store/kanban';
import { projectChatSettings, setProjectChatSetting } from '../store/project-chat';
import type { Project } from '../store/types';
import { MoreMenu, type MoreMenuItem } from './chat/MoreMenu';
import { KebabIcon } from './icons';

function planGoal(project: Project): void {
  prefillKanbanPlanPrompt(project);
  queueMicrotask(() => triggerFocus(`${kanbanAgentTaskId(project.id)}:prompt`));
}

/** Project chat's own menu, beside its title: its per-project choices and actions. */
export function ProjectChatMenu(props: { project: Project }) {
  const items = (): MoreMenuItem[] => [
    {
      label: 'Plan a goal…',
      title:
        'Puts a planning prompt in the prompt box to fill in with your goal; a draft there is kept',
      run: () => planGoal(props.project),
    },
    {
      label: 'Send task reports automatically',
      title:
        'Reports on the tasks Project chat follows go to it on their own, when it is idle; otherwise they wait above its prompt box for you to send',
      checked: projectChatSettings(props.project.id).autoSendReports === true,
      toggle: true,
      run: () =>
        setProjectChatSetting(
          props.project.id,
          'autoSendReports',
          projectChatSettings(props.project.id).autoSendReports !== true,
        ),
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
