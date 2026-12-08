import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  PROJECT_CHAT_EDIT_REFUSAL,
  buildProjectChatGuardScript,
  projectChatEditRefusal,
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

  it('fails closed on a payload it cannot read or a missing project dir', () => {
    expect(run(PROJECT_CHAT, 'not json').status).toBe(2);
    expect(run(PROJECT_CHAT, edit('/work/my project/KANBAN.md'), null).status).toBe(2);
    const twoPaths = edit('/work/my project/src/a.ts', {
      x: { file_path: '/work/my project/KANBAN.md' },
    });
    expect(run(PROJECT_CHAT, twoPaths).status).toBe(2);
  });
});
