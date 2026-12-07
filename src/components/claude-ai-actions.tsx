import type { JSX } from 'solid-js';
import { warn as logWarn } from '../lib/log';
import { claudeSessionUrl } from '../lib/claude-session-url';
import {
  bringBackCloudSession,
  bringBackCloudSessionId,
  cloudHandoffCommand,
  remoteControlAgent,
  remoteControlBlocker,
  remoteControlStarted,
  runRemoteControl,
} from '../store/store';
import type { Task } from '../store/types';
import { ClaudeIcon } from './icons';

export interface ClaudeAiAction {
  label: string;
  /** Built when the menu renders, inside its owner. */
  icon: () => JSX.Element;
  title: string;
  disabled?: boolean;
  run: () => void;
}

/**
 * Hands the task to claude.ai: Remote Control for its running Claude agent, or a
 * cloud session; once a cloud session ran, opens it or brings it back here. Remote
 * Control belongs only in the agent terminal's menu.
 */
export function claudeAiActions(
  task: Task,
  actions: { open: () => void; confirmCloudHandoff: () => void },
  surface: 'task' | 'terminal',
): ClaudeAiAction[] {
  const agent = surface === 'terminal' ? remoteControlAgent(task) : null;
  const started = agent ? remoteControlStarted(agent) : false;
  const blocker = agent ? remoteControlBlocker(task, agent) : null;
  const remoteControl: ClaudeAiAction = {
    label: started ? 'Remote Control status…' : 'Enable Claude Remote Control…',
    icon: () => <ClaudeIcon size={14} />,
    title:
      blocker ??
      (started
        ? 'Shows the session link and Disconnect in the agent terminal.'
        : 'Lets you steer this agent from claude.ai and the Claude app.'),
    disabled: !!blocker,
    run: () => {
      // Its first-run confirmation and status panel appear in the agent terminal.
      actions.open();
      runRemoteControl(task.id).catch((err: unknown) =>
        logWarn('remote-control', 'Failed to send /remote-control', { err: String(err) }),
      );
    },
  };
  const cloud: ClaudeAiAction = {
    label: 'Continue in cloud…',
    icon: () => <ClaudeIcon size={14} />,
    title: 'Starts a Claude Code session on claude.ai from this branch.',
    run: actions.confirmCloudHandoff,
  };
  const sessionId = bringBackCloudSessionId(task);
  const cloudSession: ClaudeAiAction[] = sessionId
    ? [
        {
          label: 'Open cloud session',
          icon: () => <ClaudeIcon size={14} />,
          title: "Opens the task's last cloud session on claude.ai.",
          run: () => window.open(claudeSessionUrl(sessionId), '_blank'),
        },
        {
          label: 'Bring cloud session here',
          icon: () => <ClaudeIcon size={14} />,
          title:
            "Runs claude --teleport in a new terminal of this task: it checks out the session's branch and continues its conversation here.",
          run: () => {
            // The task menu can be opened from a row; the new terminal shows in the task.
            if (surface === 'task') actions.open();
            bringBackCloudSession(task.id);
          },
        },
      ]
    : [];
  return [
    ...(agent ? [remoteControl] : []),
    ...(cloudHandoffCommand(task) ? [cloud] : []),
    ...cloudSession,
  ];
}
