import { createSignal } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { isCodexCommand } from '../lib/agent-args';
import { confirm } from '../lib/dialog';
import { projectChatSettingOn, type ProjectChatSetting } from '../lib/project-chat';
import { store } from '../store/core';
import { triggerFocus } from '../store/focused-panel';
import { prefillKanbanPlanPrompt } from '../store/kanban';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import {
  changeProjectChatAutoReview,
  changeProjectChatConfirmTasks,
  projectChatSettings,
  setProjectChatSetting,
} from '../store/project-chat';
import { freshProjectChatBlocker } from '../store/project-chat-fresh';
import {
  skipHandover,
  startFreshProjectChatWithHandover,
  writingHandover,
} from '../store/project-chat-fresh-handover';
import { newTaskAgentDef } from '../store/project-chat-models';
import { openProjectTab } from '../store/project-tab';
import { setUpProject } from '../store/project-setup';
import type { Project } from '../store/types';
import { MoreMenu, type MoreMenuItem } from './chat/MoreMenu';
import { KebabIcon } from './icons';
import { Dialog } from './Dialog';
import { DialogFooter } from './DialogFooter';
import { ProjectChatModels } from './ProjectChatModels';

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
  const [modelsOpen, setModelsOpen] = createSignal(false);
  const on = (key: ProjectChatSetting) =>
    projectChatSettingOn(projectChatSettings(props.project.id), key);
  const setting = (key: ProjectChatSetting, label: string, title: string): MoreMenuItem => ({
    label,
    title,
    checked: on(key),
    toggle: true,
    run: () => setProjectChatSetting(props.project.id, key, !on(key)),
  });
  // Its tasks run on the same agent, and only Codex has a review that can answer for the user.
  // Once ticked it stays in reach, as a task can be changed to Codex before it starts.
  const offersAutoReview = () => {
    const chat = store.tasks[kanbanAgentTaskId(props.project.id)];
    return isCodexCommand(chat && newTaskAgentDef(chat)?.command) || on('codexAutoReview');
  };
  const items = (): MoreMenuItem[] => [
    {
      label: 'Project brief',
      run: () => openProjectTab(props.project.id, 'overview'),
    },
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
    { label: 'Models and reasoning…', run: () => setModelsOpen(true) },
    setting(
      'autoSendReports',
      'Send task reports automatically',
      'Reports on the tasks Project chat follows go to it on their own, when it is idle; routine ones, such as a finished turn without a question, wait up to 10 minutes for one that needs a decision. Otherwise they wait above its prompt box for you to send',
    ),
    setting(
      'keepRunning',
      'Keep Project chat running',
      'Starts it with the app and restarts it after it exits, so reports and scheduled prompts reach it while neither Plan nor the project page shows it',
    ),
    setting(
      'answerTaskQuestions',
      'Answer routine questions from tasks',
      'When a task it follows ends its turn with a question that the task’s assignment, its card or project memory settles, Project chat answers it and says so in its chat. Questions about scope, cost or data, requests for permission, and prompts a task waits at still come to you',
    ),
    setting(
      'babysitTasks',
      'Babysit its pull requests',
      'When a task Project chat created opens a pull request, its failing checks, conflicts and review comments from people who can push to the repository go to the task’s agent. Only for pull requests you opened; turning Babysit off on a task keeps it off for that pull request. Unticking this leaves it on where it is on already',
    ),
    ...(offersAutoReview()
      ? [
          {
            label: 'Let Codex work unattended',
            title:
              'When a step needs approval, such as a commit, network access or starting a task, Codex’s automatic review answers instead of you; it can refuse. Applies to Project chat (its terminal view after a restart) and to tasks it starts from then on. Unticked again, Codex asks you. Until you first tick it, Codex’s own settings decide; since version 0.180 they often use the review too',
            checked: on('codexAutoReview'),
            toggle: true,
            run: () => changeProjectChatAutoReview(props.project.id, !on('codexAutoReview')),
          },
        ]
      : []),
    {
      label: 'Confirm tasks you didn’t ask for',
      title:
        'What you ask Project chat for starts at once. Tasks it creates after a task report or a scheduled prompt wait as cards above its prompt box until you start, edit or dismiss them',
      checked: projectChatSettings(props.project.id).confirmTasks !== false,
      toggle: true,
      run: () =>
        changeProjectChatConfirmTasks(
          props.project.id,
          projectChatSettings(props.project.id).confirmTasks === false,
        ),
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
    <>
      <MoreMenu
        class="github-agent-menu"
        label="Project chat menu"
        icon={<KebabIcon size={14} />}
        iconOnly
        items={items()}
      />
      <Dialog
        open={modelsOpen()}
        onClose={() => setModelsOpen(false)}
        width="380px"
        ariaLabel="Project chat models"
      >
        <div class="project-chat-models">
          <strong>Project chat models</strong>
          <span>
            Changes apply to the next session. The strategist helps with harder decisions such as
            task overlap and merge order.
          </span>
          <ProjectChatModels projectId={props.project.id} />
        </div>
        <DialogFooter>
          <button type="button" class="btn-primary" onClick={() => setModelsOpen(false)}>
            Done
          </button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
