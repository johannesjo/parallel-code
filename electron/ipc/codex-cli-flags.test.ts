import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codexExecEffort,
  codexExecHasFlags,
  codexServerDeprecatesConfigFlag,
  codexWithoutMcpServers,
} from './codex-cli-flags.js';

/**
 * A stand-in `codex` that prints `<subcommand>.help` of the folder it runs in and fails
 * without one. The folder decides, as with a version manager's `codex`.
 */
const FAKE_CODEX = `#!/bin/sh
[ "$2" = --help ] && cat "$1.help"
`;

/** Excerpts of what the real versions print. */
const CONFIG_0_167 = `
Options:
  -c, --config <key=value>
          Override a configuration value that would otherwise be loaded from \`~/.codex/config.toml\`.
          Use a dotted path (\`foo.bar.baz\`) to override nested values. The \`value\` portion is parsed
`;
const CONFIG_0_180 = `
Options:
  -c, --config <key=value>
          Deprecated. Override a legacy configuration key.
          
          Prefer a dedicated flag or set the key in \`config.toml\`. Use dotted paths for nested keys.
`;
const WEB_SEARCH = `
      --web-search <MODE>
          Select the built-in web search mode for local exec. Full access can promote cached to live
`;
const EFFORT = `
      --effort <LEVEL>
          Reasoning effort for the conversation (for example, high). Cloud saves it on the thread
`;
const REMOTE = `
      --remote <ADDR>
          Connect to an existing app server. New turns inherit the thread's model and effort. Use
          --model and --effort to update those defaults. A prompt joining an active goal turn uses
`;

describe.skipIf(process.platform === 'win32')('what the installed Codex says it takes', () => {
  let dir: string;
  let codex: string;
  const help = (subcommand: string, text: string) =>
    fs.writeFileSync(path.join(dir, `${subcommand}.help`), text);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-cli-flags-'));
    codex = path.join(dir, 'codex');
    fs.writeFileSync(codex, FAKE_CODEX, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['0.180.0', CONFIG_0_180 + WEB_SEARCH + EFFORT + REMOTE, true],
    ['0.167.0', CONFIG_0_167, false],
    ['one with only some of the flags', CONFIG_0_180 + WEB_SEARCH, false],
    ['one that only mentions a flag', CONFIG_0_180 + WEB_SEARCH + REMOTE, false],
    [
      'one told to print in colour',
      '      \u001b[1m--web-search\u001b[0m <MODE>\n      \u001b[1m--effort\u001b[0m <LEVEL>\n',
      true,
    ],
  ])(
    'reads whether `codex exec` has flags for its settings from the help of %s',
    async (_, text, hasFlags) => {
      help('exec', text);
      expect(await codexExecHasFlags(codex, dir)).toBe(hasFlags);
    },
  );

  it.each([
    ['0.180.0', CONFIG_0_180, true],
    ['0.167.0', CONFIG_0_167, false],
    ['a version that dropped it', EFFORT, true],
  ])('reads whether `-c` is on its way out from the help of %s', async (_, text, deprecated) => {
    help('app-server', text);
    expect(await codexServerDeprecatesConfigFlag(codex, dir)).toBe(deprecated);
  });

  it('counts on `-c`, which every version takes, when Codex does not say', async () => {
    expect(await codexExecHasFlags(codex, dir)).toBe(false);
    expect(await codexServerDeprecatesConfigFlag(codex, dir)).toBe(false);
    expect(await codexServerDeprecatesConfigFlag(path.join(dir, 'missing'), dir)).toBe(false);
  });
});

/**
 * A stand-in `codex` that adds each call to `calls` in its home, then prints the `list` there
 * or fails with the `error`. With a file `old` it refuses the setting that came with 0.176.0,
 * and with a file `silent` it does not answer.
 */
const FAKE_MCP_LIST = `#!/bin/sh
echo "$(pwd -P)> $*" >> "$CODEX_HOME/calls"
[ -e "$CODEX_HOME/silent" ] && exec sleep 5
case "$*" in
  *disabled*) [ -e "$CODEX_HOME/old" ] && echo 'Error: unknown variant disabled' >&2 && exit 1 ;;
esac
[ -e "$CODEX_HOME/error" ] && cat "$CODEX_HOME/error" >&2 && exit 1
cat "$CODEX_HOME/list"
`;

/** What 0.144.0, 0.66.0 and 0.180.0 print about a `config.toml` they can't use. */
const BROKEN_FILE = `WARNING: proceeding, even though we could not create PATH aliases
Error: failed to load configuration

Caused by:
    0: /home/me/.codex/config.toml:3:25: invalid basic string, expected \`"\`
    1: TOML parse error at line 3, column 25
         |
       3 | OPENAI_API_KEY = "sk-123
         |                         ^
       invalid basic string, expected \`"\`
       
`;
const BROKEN_FILE_0_66 = `Error: failed to load configuration

Caused by:
    TOML parse error at line 3, column 25
      |
    3 | OPENAI_API_KEY = "sk-123
      |                         ^
    invalid basic string, expected \`"\`
    
`;
const WRONG_TYPE = `Error: failed to load bootstrap configuration

Caused by:
    invalid type: integer \`5\`, expected a string
    in \`model_provider\`
    
`;

describe.skipIf(process.platform === 'win32')("a run without the user's MCP servers", () => {
  const NO_PLUGINS_OR_APPS = ['-c', 'features.plugins=false', '-c', 'features.apps=false'];
  /** The server behind the apps of a ChatGPT login, which Codex adds and doesn't list. */
  const APPS = '"codex_apps"={url="http://localhost",enabled=false}';
  const REFUSED = 'Codex was not started, because its MCP servers could not be turned off: ';
  let home: string;
  let project: string;
  const write = (name: string, text = '') => fs.writeFileSync(path.join(home, name), text);
  const lists = (servers: unknown) => write('list', JSON.stringify(servers));
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  const flags = (codex = 'codex', signal?: AbortSignal) => {
    const env = { ...process.env, CODEX_HOME: home };
    return codexWithoutMcpServers(path.join(home, codex), { cwd: project, env, signal });
  };

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-mcp-')));
    project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(home, 'codex'), FAKE_MCP_LIST, { mode: 0o755 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('turns off every server Codex lists, each as the kind it is', async () => {
    lists([
      { name: 'files', enabled: true, transport: { type: 'stdio', command: 'npx' } },
      { name: 'a "b".c\\d ü', enabled: true, transport: { type: 'stdio', command: 'npx' } },
      {
        name: 'tracker',
        enabled: true,
        transport: { type: 'streamable_http', url: 'https://tracker.example/mcp' },
      },
      { name: 'old', enabled: false, transport: { type: 'stdio', command: 'old' } },
    ]);
    const off = [
      APPS,
      '"files"={command="off",enabled=false}',
      String.raw`"a \"b\".c\\d ü"={command="off",enabled=false}`,
      '"tracker"={url="http://localhost",enabled=false}',
      '"old"={command="off",enabled=false}',
    ];
    expect(await flags()).toEqual([...NO_PLUGINS_OR_APPS, '-c', `mcp_servers={${off.join(',')}}`]);
  });

  it('turns off only the server Codex adds when it lists none', async () => {
    lists([]);
    expect(await flags()).toEqual([...NO_PLUGINS_OR_APPS, '-c', `mcp_servers={${APPS}}`]);
  });

  it("names a server once that the user's config has too, as Codex refuses a second", async () => {
    lists([{ name: 'codex_apps', enabled: false, transport: { type: 'stdio', command: 'x' } }]);
    expect((await flags()).pop()).toBe('mcp_servers={"codex_apps"={command="off",enabled=false}}');
  });

  it("asks once, in the run's own folder and home, and looks up no logins", async () => {
    lists([]);
    await flags();
    expect(calls()).toEqual([
      `${project}> ${NO_PLUGINS_OR_APPS.join(' ')} -c mcp_oauth_credentials_store="disabled" mcp list --json`,
    ]);
  });

  it('asks again without that setting when an older version refuses it', async () => {
    write('old');
    lists([{ name: 'files', transport: { type: 'stdio' } }]);
    expect((await flags()).pop()).toContain('"files"={command="off",enabled=false}');
    expect(calls()).toHaveLength(2);
    expect(calls()[1]).toBe(`${project}> ${NO_PLUGINS_OR_APPS.join(' ')} mcp list --json`);
  });

  it.each([
    [
      "can't read a file, and does not quote it",
      BROKEN_FILE,
      'failed to load configuration: /home/me/.codex/config.toml:3:25: invalid basic string, expected `"`',
    ],
    [
      "can't read a file, and quotes it at once",
      BROKEN_FILE_0_66,
      'failed to load configuration: TOML parse error at line 3, column 25',
    ],
    [
      "can't use a setting",
      WRONG_TYPE,
      'failed to load bootstrap configuration: invalid type: integer `5`, expected a string in `model_provider`',
    ],
    [
      'has no such command',
      "error: unrecognized subcommand 'list'\n",
      "unrecognized subcommand 'list'",
    ],
  ])('lets no run start when Codex %s', async (_, error, reason) => {
    write('error', error);
    await expect(flags()).rejects.toThrow(new Error(REFUSED + reason));
  });

  it.each([
    ['something other than a list', { servers: [] }],
    ['servers without their names', [{ id: 'files', transport: { type: 'stdio' } }]],
  ])('lets no run start when Codex prints %s', async (_, printed) => {
    lists(printed);
    await expect(flags()).rejects.toThrow(new Error(`${REFUSED}Codex did not list them`));
  });

  it('lets no run start when Codex is silent or missing', async () => {
    const soon = AbortSignal.timeout(50);
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(soon);
    write('silent');
    await expect(flags()).rejects.toThrow(new Error(`${REFUSED}Codex did not answer in time`));
    vi.restoreAllMocks();
    await expect(flags('missing')).rejects.toThrow(`${REFUSED}spawn ${home}/missing ENOENT`);
  });

  it('stops asking, and does not ask again, once the run is cancelled', async () => {
    write('silent');
    const run = new AbortController();
    const asked = flags('codex', run.signal);
    await vi.waitFor(() => expect(calls()).toHaveLength(1));
    run.abort();
    const cancelledAt = Date.now();
    await expect(asked).rejects.toThrow(REFUSED);
    // The stand-in would answer nothing for 5 s.
    expect(Date.now() - cancelledAt).toBeLessThan(2_000);
    expect(calls()).toHaveLength(1);
  });
});

it('passes the reasoning level by flag, or as the TOML value `-c` takes', () => {
  expect(codexExecEffort('high', true)).toEqual(['--effort', 'high']);
  expect(codexExecEffort('high', false)).toEqual(['-c', 'model_reasoning_effort="high"']);
});
