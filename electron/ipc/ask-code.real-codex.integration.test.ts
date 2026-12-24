import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import type { BrowserWindow } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { askAboutCode, runConsult } from './ask-code.js';

/**
 * Runs the installed `codex` as the app does and checks that none of the user's MCP servers
 * starts. Codex once stopped heeding the flags for that without a word, which a stand-in
 * can't show: docs/codex-config-flag.md. A local server plays the model, so it costs nothing:
 *   RUN_REAL_CODEX_TEST=1 npm run test:unit -- electron/ipc/ask-code.real-codex.integration.test.ts
 */
const RUN = process.env.RUN_REAL_CODEX_TEST === '1';

/** What a model that says "pong" streams back. */
const PONG = [
  { type: 'response.created', response: { id: 'r1' } },
  {
    type: 'response.output_item.done',
    item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] },
  },
  {
    type: 'response.completed',
    response: { id: 'r1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
  },
]
  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  .join('');

describe.skipIf(!RUN)("the installed Codex, without the user's MCP servers", () => {
  let root: string;
  let worktree: string;
  let server: http.Server;
  /** The HTTP servers among the MCP servers that were started. */
  const started = new Set<string>();
  const startedDir = () => path.join(root, 'started');

  function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }

  /** Not a real server: it leaves a file with its name, which is all this needs. */
  const stdioServer = (name: string) => ({
    command: 'touch',
    args: [path.join(startedDir(), name)],
  });
  const stdioServerToml = (key: string, name: string) =>
    `[mcp_servers.${key}]\ncommand = "touch"\nargs = [${JSON.stringify(path.join(startedDir(), name))}]\n`;

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-real-codex-')));
    fs.mkdirSync(startedDir());
    server = http.createServer((req, res) => {
      req.resume();
      // Before 0.176.0, listing it brings a GET, which asks whether it wants a login.
      if (req.method === 'POST' && req.url === '/mcp') started.add('user-http');
      if (req.url !== '/v1/responses') return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(PONG);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    write('project/.codex/config.toml', stdioServerToml('project', 'project'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: path.join(root, 'project'),
      });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'initial');
    worktree = path.join(root, 'project', '.worktrees', 'task');
    git('worktree', 'add', '-q', worktree);

    const plugin = 'home/plugins/cache/local/sample/1.0.0';
    write(
      `${plugin}/.codex-plugin/plugin.json`,
      JSON.stringify({ name: 'sample', version: '1.0.0', mcpServers: './.mcp.json' }),
    );
    write(`${plugin}/.mcp.json`, JSON.stringify({ mcpServers: { plugin: stdioServer('plugin') } }));
    write(
      'home/config.toml',
      [
        'model = "local-model"\nmodel_provider = "local"\n',
        `[model_providers.local]\nname = "local"\nbase_url = "${url}/v1"\nwire_api = "responses"\n`,
        `[projects.${JSON.stringify(path.join(root, 'project'))}]\ntrust_level = "trusted"\n`,
        stdioServerToml('user-stdio', 'user-stdio'),
        // Older versions refuse this name; 0.167.0 starts it.
        stdioServerToml('"user.dotted"', 'user-dotted'),
        `[mcp_servers.user-http]\nurl = "${url}/mcp"\n`,
        '[plugins."sample@local"]\nenabled = true\n',
      ].join('\n'),
    );
    write('codex.env', `CODEX_HOME=${path.join(root, 'home')}\n`);
  });

  afterAll(() => {
    server?.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    started.clear();
    for (const name of fs.readdirSync(startedDir())) fs.rmSync(path.join(startedDir(), name));
  });

  const allStarted = () => [...started, ...fs.readdirSync(startedDir())].sort();

  /** Asks as the app does, and resolves with what it sent back once it is done. */
  function ask(kind: 'question' | 'consult'): Promise<unknown[]> {
    return new Promise((resolve) => {
      const messages: unknown[] = [];
      const send = (message: unknown) => {
        messages.push(message);
        if ((message as { type: string }).type === 'done') resolve(messages);
      };
      const run = {
        requestId: kind,
        prompt: 'ping',
        cwd: worktree,
        envFile: path.join(root, 'codex.env'),
        provider: 'codex' as const,
      };
      if (kind === 'consult') return runConsult({ ...run, taskId: 't1' }, send);
      const webContents = { send: (_channel: string, message: unknown) => send(message) };
      const win = { isDestroyed: () => false, webContents } as unknown as BrowserWindow;
      askAboutCode(win, { ...run, channelId: 'c1' });
    });
  }

  it('would start them on its own', async () => {
    const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', 'ping'];
    // Without the protocol, 0.125.0 can't clone its plugin catalog, which would outlast the run.
    const env = {
      ...process.env,
      CODEX_HOME: path.join(root, 'home'),
      GIT_ALLOW_PROTOCOL: 'file',
    };
    const run = promisify(execFile)('codex', args, { cwd: worktree, env });
    run.child.stdin?.end();
    await run;
    expect(allStarted()).toEqual(
      expect.arrayContaining(['plugin', 'project', 'user-http', 'user-stdio']),
    );
  }, 60_000);

  it.each(['question', 'consult'] as const)(
    'answers a %s and starts none of them',
    async (kind) => {
      const config = path.join(root, 'home', 'config.toml');
      const before = fs.readFileSync(config, 'utf8');
      const messages = await ask(kind);
      expect(messages).toContainEqual({ type: 'chunk', text: 'pong' });
      expect(messages[messages.length - 1]).toEqual({ type: 'done', exitCode: 0 });
      expect(allStarted()).toEqual([]);
      expect(fs.readFileSync(config, 'utf8')).toBe(before);
    },
    60_000,
  );
});
