import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  PROJECT_CHAT_BUDGET_REFUSAL,
  PROJECT_CHAT_EDIT_REFUSAL,
  PROJECT_CHAT_SUBAGENT_REFUSAL,
  PROJECT_CHAT_TURN_BUDGET,
  buildProjectChatGuardScript,
  createProjectChatTurnBudget,
  projectChatEditRefusal,
  projectChatToolRefusal,
} from './project-chat-guard.js';

const ROOT = '/work/my project';
const PROJECT_CHAT = 'kanban-agent-p1';

describe('projectChatEditRefusal', () => {
  it('lets every session but Project chat edit anything', () => {
    for (const taskId of [undefined, 'task-1', 'gh-agent-p1'])
      expect(projectChatEditRefusal(taskId, { file_path: '/work/my project/src/a.ts' }, ROOT)).toBe(
        null,
      );
  });

  it('lets Project chat edit only KANBAN.md in the project root', () => {
    expect(
      projectChatEditRefusal(PROJECT_CHAT, { file_path: '/work/my project/KANBAN.md' }, ROOT),
    ).toBe(null);
    for (const file of [
      '/work/my project/src/a.ts',
      '/work/my project/docs/KANBAN.md',
      '/work/my project/sub/../src/a.ts',
      'KANBAN.md',
    ])
      expect(projectChatEditRefusal(PROJECT_CHAT, { file_path: file }, ROOT)).toBe(
        PROJECT_CHAT_EDIT_REFUSAL,
      );
  });

  it('refuses notebook edits and input it cannot read', () => {
    expect(
      projectChatEditRefusal(PROJECT_CHAT, { notebook_path: '/work/my project/n.ipynb' }, ROOT),
    ).toBe(PROJECT_CHAT_EDIT_REFUSAL);
    for (const input of [null, {}, { file_path: 3 }])
      expect(projectChatEditRefusal(PROJECT_CHAT, input, ROOT)).toBe(PROJECT_CHAT_EDIT_REFUSAL);
  });
});

describe('projectChatToolRefusal', () => {
  it('refuses Project chat a sub-agent and tells it to hand the work to a task', () => {
    for (const tool of ['Agent', 'Task'])
      expect(projectChatToolRefusal(PROJECT_CHAT, tool, { prompt: 'look' }, ROOT)).toBe(
        PROJECT_CHAT_SUBAGENT_REFUSAL,
      );
    expect(PROJECT_CHAT_SUBAGENT_REFUSAL).toContain('list_created_tasks');
    expect(PROJECT_CHAT_SUBAGENT_REFUSAL).toContain("create_task now with relation 'independent'");
    expect(projectChatToolRefusal('task-1', 'Agent', {}, ROOT)).toBe(null);
  });

  it('applies the edit rule to edit tools and lets other tools through', () => {
    expect(
      projectChatToolRefusal(PROJECT_CHAT, 'Edit', { file_path: '/work/my project/a.ts' }, ROOT),
    ).toBe(PROJECT_CHAT_EDIT_REFUSAL);
    expect(
      projectChatToolRefusal(
        PROJECT_CHAT,
        'Write',
        { file_path: '/work/my project/KANBAN.md' },
        ROOT,
      ),
    ).toBe(null);
    expect(projectChatToolRefusal(PROJECT_CHAT, 'TaskCreate', {}, ROOT)).toBe(null);
    expect(
      projectChatToolRefusal(PROJECT_CHAT, 'Read', { file_path: '/work/my project/a.ts' }, ROOT),
    ).toBe(null);
  });
});

describe('createProjectChatTurnBudget', () => {
  const read = { file_path: '/work/my project/src/a.ts' };

  it('lets Project chat investigate a little each turn, then refuses until the next turn', () => {
    const budget = createProjectChatTurnBudget(PROJECT_CHAT, ROOT);
    const tools = ['Read', 'Grep', 'Glob', 'Bash'];
    for (let i = 0; i < PROJECT_CHAT_TURN_BUDGET; i++)
      expect(budget.refusal(tools[i % tools.length], read)).toBe(null);
    expect(budget.refusal('Bash', { command: 'npm test' })).toBe(PROJECT_CHAT_BUDGET_REFUSAL);
    expect(budget.refusal('Read', read)).toBe(PROJECT_CHAT_BUDGET_REFUSAL);
    expect(PROJECT_CHAT_BUDGET_REFUSAL).toContain('create_task');
    expect(budget.reset()).toEqual({ used: PROJECT_CHAT_TURN_BUDGET, refused: 2 });
    expect(budget.reset()).toEqual({ used: 0, refused: 0 });
    expect(budget.refusal('Read', read)).toBe(null);
  });

  it('never counts reading the board, other tools, or another session', () => {
    const budget = createProjectChatTurnBudget(PROJECT_CHAT, ROOT);
    for (let i = 0; i < PROJECT_CHAT_TURN_BUDGET; i++) budget.refusal('Grep', { pattern: 'x' });
    expect(budget.refusal('Read', { file_path: '/work/my project/KANBAN.md' })).toBe(null);
    expect(budget.refusal('mcp__parallel-code__list_created_tasks', {})).toBe(null);
    expect(budget.refusal('WebSearch', {})).toBe(null);
    const task = createProjectChatTurnBudget('task-1', ROOT);
    for (let i = 0; i <= PROJECT_CHAT_TURN_BUDGET; i++)
      expect(task.refusal('Read', read)).toBe(null);
  });
});

describe.skipIf(process.platform === 'win32')('buildProjectChatGuardScript', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-guard-'));
  const script = path.join(dir, 'guard.sh');
  fs.writeFileSync(script, buildProjectChatGuardScript());
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  function run(taskId: string, payload: string, root: string | null = ROOT) {
    const env: Record<string, string> = { PATH: process.env.PATH ?? '' };
    env.PARALLEL_CODE_TASK_ID = taskId;
    if (root !== null) env.CLAUDE_PROJECT_DIR = root;
    const result = spawnSync('/bin/sh', [script], { input: payload, env, encoding: 'utf8' });
    return { status: result.status, stderr: result.stderr };
  }
  const edit = (file: string, extra = {}) =>
    JSON.stringify({
      cwd: '/elsewhere',
      tool_name: 'Write',
      tool_input: {
        file_path: file,
        content: '"file_path":"/work/my project/KANBAN.md"',
        ...extra,
      },
    });

  it('lets other sessions through without reading the payload', () => {
    expect(run('task-1', edit('/work/my project/src/a.ts')).status).toBe(0);
    expect(run('task-1', 'not json').status).toBe(0);
  });

  it('lets Project chat write KANBAN.md in the project root', () => {
    expect(run(PROJECT_CHAT, edit('/work/my project/KANBAN.md')).status).toBe(0);
    const pretty = JSON.stringify(
      { tool_input: { file_path: '/work/my project/KANBAN.md' } },
      null,
      2,
    );
    expect(run(PROJECT_CHAT, pretty).status).toBe(0);
  });

  it('accepts a Windows path, whose backslashes JSON escapes', () => {
    const root = 'C:\\work\\proj';
    expect(run(PROJECT_CHAT, edit('C:\\work\\proj\\KANBAN.md'), root).status).toBe(0);
    expect(run(PROJECT_CHAT, edit('C:\\work\\proj\\src\\a.ts'), root).status).toBe(2);
  });

  it('refuses any other edit by Project chat with the reason on stderr', () => {
    const refused = run(PROJECT_CHAT, edit('/work/my project/src/a.ts'));
    expect(refused).toEqual({ status: 2, stderr: `${PROJECT_CHAT_EDIT_REFUSAL}\n` });
    expect(run(PROJECT_CHAT, edit('/work/my project/docs/KANBAN.md')).status).toBe(2);
    expect(run(PROJECT_CHAT, edit('/work/my project/x/../KANBAN.md')).status).toBe(2);
  });

  it("refuses Project chat's sub-agents, but not other sessions' or similarly named tools", () => {
    const tool = (name: string, spacing = '') =>
      `{"tool_name":${spacing}"${name}","tool_input":{"prompt":"read the code"}}`;
    for (const name of ['Agent', 'Task'])
      expect(run(PROJECT_CHAT, tool(name, ' '))).toEqual({
        status: 2,
        stderr: `${PROJECT_CHAT_SUBAGENT_REFUSAL}\n`,
      });
    expect(run('task-1', tool('Agent')).status).toBe(0);
    // A Write naming KANBAN.md stays allowed though its content mentions a sub-agent.
    const write = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: '/work/my project/KANBAN.md', content: '"tool_name":"Agent"' },
    });
    expect(run(PROJECT_CHAT, write).status).toBe(0);
  });

  it('fails closed on a payload it cannot read or a missing project dir', () => {
    expect(run(PROJECT_CHAT, 'not json').status).toBe(2);
    expect(run(PROJECT_CHAT, edit('/work/my project/KANBAN.md'), null).status).toBe(2);
    const twoPaths = edit('/work/my project/src/a.ts', {
      x: { file_path: '/work/my project/KANBAN.md' },
    });
    expect(run(PROJECT_CHAT, twoPaths).status).toBe(2);
  });
});
