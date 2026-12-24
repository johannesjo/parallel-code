import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexForQuestion } from './codex-mcp-servers.js';

/**
 * A stand-in `codex`. The files beside it say what it prints as `exec --help`, how it
 * answers `config/read` as `app-server`, and whether it dies instead.
 */
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const args = process.argv.slice(2);
if (args.join(' ') === 'exec --help') {
  console.log(read('help'));
  process.exit(0);
}
if (read('dying-words')) {
  console.error(read('dying-words'));
  process.exit(1);
}
const reply = (id, body) => console.log(JSON.stringify({ id, ...body }));
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') reply(id, { result: {} });
  if (method !== 'config/read') return;
  const asked = { args, params, cwd: process.cwd(), home: process.env.CODEX_HOME };
  fs.writeFileSync(path.join(__dirname, 'asked'), JSON.stringify(asked));
  reply(id, JSON.parse(read('reply')));
});
`;
const HELP_WITH_FLAGS = '      --web-search <MODE>\n      --effort <LEVEL>\n';
const FAILED =
  'Codex was not started, because its MCP servers could not be switched off: ' as const;
/** How Codex quotes a broken line of a config file in its error. */
const QUOTED_LINES = [
  '  |',
  '3 | env = { TRACKER_TOKEN = "made-up-token }',
  '  |                                         ^',
];

describe.skipIf(process.platform === 'win32')('codexForQuestion', () => {
  let dir: string;
  let project: string;
  const set = (name: string, value: string) => fs.writeFileSync(path.join(dir, name), value);
  const configured = (servers?: object) =>
    set(
      'reply',
      JSON.stringify({ result: { config: { model: 'gpt-5.5', mcp_servers: servers } } }),
    );
  const refuse = (message: string) => set('reply', JSON.stringify({ error: { message } }));
  const ask = () =>
    codexForQuestion(path.join(dir, 'codex'), {
      cwd: project,
      env: { ...process.env, CODEX_HOME: '/work-codex' },
    });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-mcp-servers-')));
    project = path.join(dir, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(dir, 'codex'), FAKE_CODEX, { mode: 0o755 });
    // As in codex-trust.test.ts: a package.json above the temp dir must not make it a module.
    set('package.json', '{"type":"commonjs"}');
    set('help', HELP_WITH_FLAGS);
    set('dying-words', '');
    configured();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('switches every configured server off by name, keeping its kind of transport', async () => {
    configured({
      files: { command: 'node', args: ['files.js'], enabled: true },
      docs: { url: 'https://docs.example/mcp', enabled: true },
      'my.notes': { command: 'notes' },
    });
    const { noMcpServers } = await ask();
    expect(noMcpServers.slice(-2)).toEqual([
      '-c',
      'mcp_servers={' +
        '"files"={command="true",enabled=false},' +
        '"docs"={url="http://localhost",enabled=false},' +
        '"my.notes"={command="true",enabled=false}}',
    ]);
  });

  it.each([
    ['flags', HELP_WITH_FLAGS, true, ['--disable', 'plugins', '--disable', 'apps']],
    [
      'config overrides, for a Codex without flags',
      '',
      false,
      ['-c', 'features.plugins=false', '-c', 'features.apps=false'],
    ],
  ])('switches the servers of plugins and apps off by %s', async (_, help, hasFlags, off) => {
    set('help', help);
    expect(await ask()).toEqual({ hasFlags, noMcpServers: [...off, '-c', 'mcp_servers={}'] });
  });

  it("asks in the run's folder and environment, where a project adds its own servers", async () => {
    await ask();
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'asked'), 'utf8'))).toEqual({
      args: ['-c', 'features.plugins=false', '-c', 'features.apps=false', 'app-server'],
      params: { includeLayers: false, cwd: project },
      cwd: project,
      home: '/work-codex',
    });
  });

  it('leaves an old Codex that does not know the request with an empty table', async () => {
    set('help', '');
    refuse('Invalid request: unknown variant `config/read`, expected one of `initialize`');
    expect((await ask()).noMcpServers.slice(-2)).toEqual(['-c', 'mcp_servers={}']);
  });

  it('rejects when a newer Codex no longer knows it, as an empty table does nothing there', async () => {
    refuse('Invalid request: unknown variant `config/read`, expected one of `initialize`');
    await expect(ask()).rejects.toThrow(`${FAILED}this version of Codex does not list them`);
  });

  it("rejects with Codex's reason, on one line, when it cannot read its configuration", async () => {
    refuse('invalid configuration: invalid transport\nin `mcp_servers.files`\n');
    await expect(ask()).rejects.toThrow(
      `${FAILED}invalid configuration: invalid transport in \`mcp_servers.files\``,
    );
  });

  it('rejects when the answer holds no configuration', async () => {
    set('reply', '{"result":{}}');
    await expect(ask()).rejects.toThrow(`${FAILED}Codex did not answer with its configuration`);
  });

  // As 0.180.0 answers for a project's own file.
  it('leaves out the config line that Codex quotes, as it can hold a token', async () => {
    const where = 'Error parsing project config file: TOML parse error at line 3, column 41';
    refuse([where, ...QUOTED_LINES, 'unclosed inline table, expected `}`', ''].join('\n'));
    await expect(ask()).rejects.toThrow(`${FAILED}${where} unclosed inline table, expected \`}\``);
  });

  // As 0.66.0 prints it.
  it('rejects with the reason of a Codex that exits early, also without that line', async () => {
    const where = 'Error: error loading config: TOML parse error at line 3, column 41';
    const problem = 'newlines are unsupported in inline tables, expected nothing';
    set('dying-words', ['Some log line', where, ...QUOTED_LINES, problem, ''].join('\n'));
    await expect(ask()).rejects.toThrow(
      `${FAILED}Codex exited before answering: ${where} ${problem}`,
    );
  });

  it('rejects when there is no such command', async () => {
    fs.rmSync(path.join(dir, 'codex'));
    await expect(ask()).rejects.toThrow('ENOENT');
  });
});
