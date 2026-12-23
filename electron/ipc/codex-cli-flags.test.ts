import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  codexExecEffort,
  codexExecHasFlags,
  codexServerDeprecatesConfigFlag,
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

it('passes the reasoning level by flag, or as the TOML value `-c` takes', () => {
  expect(codexExecEffort('high', true)).toEqual(['--effort', 'high']);
  expect(codexExecEffort('high', false)).toEqual(['-c', 'model_reasoning_effort="high"']);
});
