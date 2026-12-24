// Project settings' Project chat tab: what Project chat may do without asking, how it runs,
// and the models it uses. The main process and running sessions go by these choices, so each
// one applies at once and not with the dialog's Save.

import { Show, type JSX } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { isCodexCommand } from '../lib/agent-args';
import { projectChatSettingOn, type ProjectChatSetting } from '../lib/project-chat';
import { store } from '../store/core';
import { openSettingsTab } from '../store/focus';
import {
  changeProjectChatAutoReview,
  changeProjectChatConfirmTasks,
  projectChatSettings,
  setProjectChatSetting,
} from '../store/project-chat';
import { newTaskAgentDef } from '../store/project-chat-models';
import { ProjectChatModels } from './ProjectChatModels';
import {
  ProjectCheckbox,
  ProjectSection,
  projectButtonStyle,
  projectHintStyle,
} from './ProjectDialogParts';
import './project-chat.css';

export function ProjectChatSettingsSection(props: { projectId: string }) {
  const on = (key: ProjectChatSetting) =>
    projectChatSettingOn(projectChatSettings(props.projectId), key);
  // Its tasks run on the same agent, and only Codex has a review that can answer for the user.
  // Once ticked it stays in reach, as a task can be changed to Codex before it starts.
  const offersAutoReview = () => {
    const chat = store.tasks[kanbanAgentTaskId(props.projectId)];
    return isCodexCommand(chat && newTaskAgentDef(chat)?.command) || on('codexAutoReview');
  };
  const Setting = (setting: { key: ProjectChatSetting; label: string; children: JSX.Element }) => (
    <ProjectCheckbox
      label={setting.label}
      checked={on(setting.key)}
      onChange={(checked) => setProjectChatSetting(props.projectId, setting.key, checked)}
      description={setting.children}
    />
  );
  return (
    <>
      <span style={projectHintStyle}>Changes on this tab apply at once, without Save.</span>

      <ProjectSection title="Without asking you, Project chat may">
        <ProjectCheckbox
          label="Start tasks you didn’t ask for"
          checked={!on('confirmTasks')}
          onChange={(checked) => changeProjectChatConfirmTasks(props.projectId, !checked)}
          description="What you ask for starts at once either way. Off, tasks it creates after a task report or a scheduled prompt wait for you under Proposed."
        />
        <Setting key="answerTaskQuestions" label="Answer routine questions from tasks">
          Only when the task’s assignment, its card or project memory settles the answer, and it
          says so in its chat. Questions about scope, cost or data, requests for permission, and
          prompts a task waits at still come to you.
        </Setting>
        <Setting key="babysitTasks" label="Babysit its pull requests">
          Failing checks, conflicts and review comments from people who can push to the repository
          go to the task’s agent. Only for pull requests you opened, on tasks Project chat created.
          Turning Babysit off on a task keeps it off there; unticking this leaves it on where it
          already is.
        </Setting>
        <Show when={offersAutoReview()}>
          <ProjectCheckbox
            label="Let Codex work unattended"
            checked={on('codexAutoReview')}
            onChange={(checked) => changeProjectChatAutoReview(props.projectId, checked)}
            description="When a step needs approval, such as a commit or network access, Codex’s automatic review answers instead of you; it can refuse. Covers Project chat (its terminal view after a restart) and the tasks it starts from then on. Until you first set it, your own Codex settings apply; since version 0.180 they often use the review too."
          />
        </Show>
      </ProjectSection>

      <ProjectSection title="Running">
        <Setting key="keepRunning" label="Keep Project chat running">
          Starts it with the app and restarts it after it exits, so reports and scheduled prompts
          reach it while neither Plan nor the project page shows it.
        </Setting>
        <Setting key="autoSendReports" label="Send task reports automatically">
          Reports on its tasks go to it when it is idle; routine ones wait up to 10 minutes for one
          that needs a decision. Off, they wait above its prompt box for you to send.
        </Setting>
      </ProjectSection>

      <ProjectSection title="Models and limits">
        <div class="project-chat-models">
          <ProjectChatModels projectId={props.projectId} />
        </div>
        <span style={projectHintStyle}>
          Models apply from its next session. The strategist helps with harder decisions, such as
          overlapping tasks and merge order.
        </span>
        <div>
          <button
            type="button"
            style={projectButtonStyle}
            title="Opens Orchestration in the app’s settings, which holds the limit for every project"
            onClick={() => openSettingsTab('orchestration')}
          >
            Limit of open tasks…
          </button>
        </div>
      </ProjectSection>
    </>
  );
}
