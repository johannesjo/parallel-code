import { reconcile } from 'solid-js/store';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentDef } from '../ipc/types';
import { buildTaskAgentArgs, modelInArgs } from '../lib/agent-args';
import { setStore } from './core';
import {
  frontDeskFor,
  launchAgentDef,
  projectChatStrategist,
  setProjectChatModels,
} from './project-chat-models';
import type { Agent, Project, Task } from './types';

const claude: AgentDef = {
  id: 'claude',
  name: 'Claude',
  description: 'Claude agent',
  command: 'claude',
  args: ['--model', 'opus'],
  resume_args: ['--continue'],
  skip_permissions_args: [],
};
const codex: AgentDef = { ...claude, id: 'codex', command: 'codex', args: [], resume_args: [] };
const copilot: AgentDef = { ...claude, id: 'copilot', command: 'copilot', args: ['--x'] };

const CHAT = 'kanban-agent-p1';
const chat = { id: CHAT, projectId: 'p1' };

function openChat(def: AgentDef): void {
  setStore('tasks', reconcile({ [CHAT]: { ...chat, agentIds: ['a1'] } as unknown as Task }));
  setStore('agents', reconcile({ a1: { id: 'a1', taskId: CHAT, def } as Agent }));
}

beforeEach(() => {
  setStore('projects', [{ id: 'p1', name: 'P', path: '/repo' } as Project]);
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
});

describe('launchAgentDef', () => {
  it("starts Project chat's Claude on Sonnet at low effort, in place of its own model", () => {
    const def = launchAgentDef(chat, claude);
    expect(def.args).toEqual(['--model', 'sonnet', '--effort', 'low']);
    // A hidden agent resumes through the picker anyway: "latest" may be another terminal's.
    expect(def.resume_args).toEqual(['--resume', '--model', 'sonnet', '--effort', 'low']);
  });

  it("starts Project chat's Codex at low reasoning on the CLI's default model", () => {
    expect(launchAgentDef(chat, codex).args).toEqual(['-c', 'model_reasoning_effort="low"']);
  });

  it("uses the project's own front desk choice", () => {
    setProjectChatModels('p1', { frontDesk: { claude: { model: 'haiku', effort: 'medium' } } });
    expect(launchAgentDef(chat, claude).args).toEqual(['--model', 'haiku', '--effort', 'medium']);
  });

  it('lets a model typed into "Resume with flags…" on the chat win over that choice', () => {
    setProjectChatModels('p1', { frontDesk: { codex: { model: 'gpt-front', effort: 'low' } } });
    const codexChat = launchAgentDef(chat, { ...codex, extra_args: ['-m', 'gpt-typed'] });
    // Codex refuses to start with two model flags, so the front desk's has to go.
    expect(buildTaskAgentArgs(codexChat, chat, false)).toEqual([
      '-c',
      'model_reasoning_effort="low"',
      '-m',
      'gpt-typed',
    ]);
    const claudeChat = launchAgentDef(chat, { ...claude, extra_args: ['--model', 'haiku'] });
    expect(modelInArgs(buildTaskAgentArgs(claudeChat, chat, false))).toBe('haiku');
  });

  it('leaves other tasks and agents without model flags alone', () => {
    expect(launchAgentDef({ id: 'task-1', projectId: 'p1' }, claude)).toBe(claude);
    expect(launchAgentDef(chat, copilot)).toBe(copilot);
  });

  it("gives the chat view only Project chat's choice, never an agent's own flags", () => {
    expect(frontDeskFor(chat, claude)).toEqual({ model: 'sonnet', effort: 'low' });
    expect(frontDeskFor({ id: 'task-1', projectId: 'p1' }, claude)).toBeUndefined();
    expect(frontDeskFor(chat, copilot)).toBeUndefined();
  });
});

describe('projectChatStrategist', () => {
  it("answers with the front desk's provider at high effort by default", () => {
    openChat(claude);
    expect(projectChatStrategist(CHAT)).toEqual({ agent: 'claude', model: 'opus', effort: 'high' });
    openChat(codex);
    expect(projectChatStrategist(CHAT)).toEqual({ agent: 'codex', model: '', effort: 'high' });
  });

  it("uses the project's choice, even another provider", () => {
    openChat(claude);
    const strategist = { agent: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh' } as const;
    setProjectChatModels('p1', { strategist });
    expect(projectChatStrategist(CHAT)).toEqual(strategist);
  });

  it('is undefined for other tasks', () => {
    setStore('tasks', 'task-1', { id: 'task-1', projectId: 'p1', agentIds: [] } as unknown as Task);
    expect(projectChatStrategist('task-1')).toBeUndefined();
    expect(projectChatStrategist(CHAT)).toBeUndefined();
  });
});
