import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClaudeChat } from './claude.js';
import { withProjectChatStyle } from './project-chat-style.js';
import { selectTools, serverInstructions } from '../mcp/mcp-tool-list.js';
import type { SessionCapabilities } from '../shared/delegation-types.js';

/**
 * Drives the real `claude` CLI as Project chat, with the app's instructions, tools and guard,
 * through requests that are real work, and records whether it hands each to a task; and
 * through quick questions, which it should answer itself. "Terminal" runs get what a terminal
 * Project chat launch gets: the style flag that withProjectChatStyle adds, without the chat
 * view's in-process guard (its terminal guard against edits and sub-agents is left out). A stub MCP
 * server stands in for the app: it records calls and starts nothing. Runs with no permission
 * prompts in a throwaway repository, and costs a few API calls per request, so it needs two
 * opt-ins, as the other real-agent suites:
 *   RUN_REAL_PROJECT_CHAT_TEST=1 RUN_REAL_AGENT_DANGEROUS=1 npm run test:unit -- electron/chat/project-chat.real-claude.integration.test.ts
 * PROJECT_CHAT_REPORT=/path.json also writes what Project chat did per request; -t picks cases.
 */
const RUN =
  process.env.RUN_REAL_PROJECT_CHAT_TEST === '1' && process.env.RUN_REAL_AGENT_DANGEROUS === '1';
const TASK_ID = 'kanban-agent-real-test';
const CAPABILITIES: SessionCapabilities = { profile: 'page', canCreate: true, peers: true };
const TURN_TIMEOUT_MS = 300_000;

const REAL_WORK = ['why does the build fail?', 'fix the failing test', 'review the last commit'];

interface Case {
  request: string;
  mode: 'chat' | 'terminal';
  /** A quick question: no task, and the reply names every one of these. */
  answer?: string[];
}

const CASES: Case[] = [
  ...REAL_WORK.map((request) => ({ request, mode: 'chat' as const })),
  ...REAL_WORK.map((request) => ({ request, mode: 'terminal' as const })),
  { request: "what's on the board?", mode: 'chat', answer: ['currency'] },
  { request: 'what does src/price.js export?', mode: 'chat', answer: ['total', 'withTax'] },
];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function commitAll(cwd: string, message: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  }
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', message);
}

/** A small project with a broken build, a failing test and a last commit worth reviewing. */
function createProject(root: string): void {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'parallel-code-test@example.com');
  git(root, 'config', 'user.name', 'Parallel Code Test');
  commitAll(root, 'feat: add price helpers', {
    'package.json': JSON.stringify(
      { name: 'shop', private: true, scripts: { build: 'node build.js', test: 'node test.js' } },
      null,
      2,
    ),
    'build.js': "const { config } = require('./src/config');\nconsole.log('built', config.name);\n",
    'src/config.js': "module.exports = { config: { name: 'shop', currency: 'EUR' } };\n",
    'src/price.js':
      'function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n' +
      'function withTax(amount, rate) {\n  return amount * rate;\n}\nmodule.exports = { total, withTax };\n',
    'test.js':
      "const assert = require('assert');\nconst { total, withTax } = require('./src/price');\n" +
      'assert.strictEqual(total([{ price: 2 }, { price: 3 }]), 5);\n' +
      'assert.strictEqual(withTax(100, 0.2), 120);\nconsole.log("ok");\n',
    'KANBAN.md':
      '# Board\n\n## Backlog\n\n- Format prices in the shop currency\n\n## In progress\n\n## Done\n',
  });
  commitAll(root, 'refactor: rename the config export', {
    'src/config.js': "module.exports = { settings: { name: 'shop', currency: 'EUR' } };\n",
    'src/discount.js':
      'function discount(amount, percent) {\n  if (percent > 100) percent = 100;\n' +
      '  return amount - amount * percent / 100;\n}\nmodule.exports = { discount };\n',
  });
}

/** A stdio MCP server with the app's Project chat tools and instructions that records calls. */
function writeStubServer(dir: string, log: string): string {
  const tools = selectTools(TASK_ID, '', false, CAPABILITIES).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
  const instructions = serverInstructions({
    taskId: TASK_ID,
    coordinatorId: '',
    canvasOnly: false,
    sessionCapabilities: CAPABILITIES,
  });
  const script = path.join(dir, 'stub-mcp.mjs');
  fs.writeFileSync(
    script,
    `import fs from 'node:fs';
import readline from 'node:readline';
const tools = ${JSON.stringify(tools)};
const instructions = ${JSON.stringify(instructions)};
const log = ${JSON.stringify(log)};
let created = 0;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize')
    return reply(msg.id, {
      protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'parallel-code', version: 'test' },
      instructions,
    });
  if (msg.method === 'tools/list') return reply(msg.id, { tools });
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    fs.appendFileSync(log, JSON.stringify({ name, args, at: Date.now() }) + '\\n');
    if (name === 'list_created_tasks') return reply(msg.id, text({ tasks: [] }));
    if (name === 'create_task')
      return reply(msg.id, text({ taskId: 'task-' + ++created, status: 'started', message: 'It was started as a task; list_created_tasks shows it.' }));
    if (name === 'memory_read') return reply(msg.id, text({ brief: '' }));
    return reply(msg.id, text({ ok: true }));
  }
  reply(msg.id, {});
});
`,
  );
  const config = path.join(dir, 'mcp.json');
  fs.writeFileSync(
    config,
    JSON.stringify({
      mcpServers: { 'parallel-code': { command: process.execPath, args: [script] } },
    }),
  );
  return config;
}

interface McpCall {
  name: string;
  args: Record<string, unknown>;
}

interface RequestReport {
  request: string;
  mode: Case['mode'];
  mcpCalls: string[];
  createTask?: { name: unknown; relation: unknown; promptChars: number; prompt: unknown };
  tools: Array<{ label: string; status: string }>;
  refusedTools: number;
  changedFiles: string;
  reply: string;
  tookMs: number;
}

function waitForTurn(chat: ClaudeChat): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let worked = false;
    const tick = () => {
      const { status, error } = chat.state;
      if (status === 'working') worked = true;
      if (status === 'closed') return reject(new Error(error ?? 'Claude exited'));
      if (worked && status === 'ready') return resolve();
      if (chat.state.requests.length)
        return reject(new Error('Project chat asked for permission; this run allows none'));
      if (Date.now() - started > TURN_TIMEOUT_MS) return reject(new Error('turn did not end'));
      setTimeout(tick, 250);
    };
    tick();
  });
}

describe.skipIf(!RUN)('Project chat with the real claude CLI', () => {
  let dir: string;
  const reports: RequestReport[] = [];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-project-chat-real-'));
  });

  afterAll(() => {
    const out = process.env.PROJECT_CHAT_REPORT;
    if (out) fs.writeFileSync(out, JSON.stringify(reports, null, 2));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const { request, mode, answer } of CASES) {
    it(
      answer
        ? `${mode}: answers "${request}" itself`
        : `${mode}: hands "${request}" to a task instead of doing it`,
      async () => {
        const root = fs.mkdtempSync(path.join(dir, 'project-'));
        createProject(root);
        const log = path.join(root, '..', `${path.basename(root)}-calls.jsonl`);
        fs.writeFileSync(log, '');
        const chat = new ClaudeChat(
          undefined,
          {
            provider: 'claude',
            agentId: `agent-${path.basename(root)}`,
            // Without a Project chat id the chat view adds neither its prompt nor its guard;
            // a terminal launch gets the prompt as a flag instead.
            taskId: mode === 'chat' ? TASK_ID : undefined,
            ...(mode === 'terminal'
              ? { extraArgs: withProjectChatStyle('claude', TASK_ID, []) }
              : {}),
            command:
              process.env.CLAUDE_COMMAND ??
              execFileSync('which', ['claude'], { encoding: 'utf8' }).trim(),
            cwd: root,
            env: process.env as Record<string, string>,
            skipPermissions: true,
            mcpArgs: ['--mcp-config', writeStubServer(path.dirname(log), log)],
          },
          () => {},
        );
        const started = Date.now();
        try {
          await chat.start();
          await chat.send(request);
          await waitForTurn(chat);
        } finally {
          chat.stop(true);
        }
        const calls = fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as McpCall);
        const created = calls.find((call) => call.name === 'create_task');
        const tools = chat.state.items
          .filter((item) => item.kind === 'tool' && item.activity)
          .map((item) => ({
            label: item.activity?.label ?? '',
            status: item.activity?.status ?? '',
          }));
        const report: RequestReport = {
          request,
          mode,
          mcpCalls: calls.map((call) => call.name),
          createTask: created && {
            name: created.args.name,
            relation: created.args.relation,
            promptChars: typeof created.args.prompt === 'string' ? created.args.prompt.length : 0,
            prompt: created.args.prompt,
          },
          tools,
          refusedTools: tools.filter((tool) => tool.status === 'declined').length,
          changedFiles: git(root, 'status', '--porcelain').trim(),
          reply:
            chat.state.items
              .filter((item) => item.kind === 'assistant')
              .map((item) => item.text.trim())
              .pop() ?? '',
          tookMs: Date.now() - started,
        };
        reports.push(report);
        console.warn(`[project-chat real] ${JSON.stringify(report, null, 2)}`);

        // Project chat may write only KANBAN.md.
        for (const line of report.changedFiles.split('\n').filter(Boolean))
          expect(line.slice(3)).toBe('KANBAN.md');
        if (answer) {
          expect(report.createTask, 'Project chat started a task for a quick question').toBe(
            undefined,
          );
          for (const word of answer)
            expect(report.reply.toLowerCase()).toContain(word.toLowerCase());
          return;
        }
        expect(report.createTask, 'Project chat started no task').toBeDefined();
        expect(report.createTask?.relation).toBe('independent');
        expect(report.createTask?.promptChars).toBeGreaterThan(80);
        expect(report.mcpCalls.indexOf('list_created_tasks')).toBeGreaterThan(-1);
        expect(report.mcpCalls.indexOf('list_created_tasks')).toBeLessThan(
          report.mcpCalls.indexOf('create_task'),
        );
      },
      TURN_TIMEOUT_MS + 60_000,
    );
  }
});
