import { kanbanAgentTaskId } from '../documents/task-id';
import { triggerFocus } from '../store/focused-panel';
import { prefillKanbanPlanPrompt } from '../store/kanban';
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
