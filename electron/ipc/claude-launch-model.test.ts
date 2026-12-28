import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readClaudeLaunchModel } from './claude-launch-model.js';

let project: string;
let command: string;
const argsFile = () => path.join(project, 'args.json');

/** A stand-in CLI that notes its arguments and answers each request on stdin. */
function fakeClaude(settingsResponse: unknown): void {
  fs.writeFileSync(
    command,
    `#!${process.execPath}
require('fs').writeFileSync(${JSON.stringify(argsFile())}, JSON.stringify(process.argv.slice(2)));
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { request_id, request } = JSON.parse(line);
  const response = request.subtype === 'get_settings' ? ${JSON.stringify(settingsResponse)} : {};
  console.log('not JSON');
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }));
});
`,
    { mode: 0o755 },
  );
}

function writeSettings(name: string, settings: unknown): void {
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', name), JSON.stringify(settings));
}

function argAfter(flag: string): string | undefined {
  const args = JSON.parse(fs.readFileSync(argsFile(), 'utf8')) as string[];
  return args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
}

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-launch-model-'));
  command = path.join(project, 'claude');
  // The stand-in is CommonJS, whatever a package.json further up says.
  fs.writeFileSync(path.join(project, 'package.json'), '{}');
});

afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

// The stand-in CLI is a script with a shebang.
describe.skipIf(process.platform === 'win32')('readClaudeLaunchModel', () => {
  it('names the model and level the CLI applied', async () => {
    fakeClaude({ applied: { model: 'claude-opus-5-6', effort: 'medium' } });
    await expect(readClaudeLaunchModel({ command, cwd: project })).resolves.toEqual({
      model: 'claude-opus-5-6',
      effort: 'medium',
    });
    expect(argAfter('--model')).toBeUndefined();
  });

  it.each(['us.anthropic.claude-opus-4-1-20250805-v1:0', 'claude-opus-4-1@20250805'])(
    'names the cloud provider id %s',
    async (model) => {
      fakeClaude({ applied: { model, effort: 'high' } });
      await expect(readClaudeLaunchModel({ command, cwd: project })).resolves.toEqual({
        model,
        effort: 'high',
      });
    },
  );

  it('keeps hooks and MCP servers from running', async () => {
    fakeClaude({ applied: { model: 'claude-opus-5-6', effort: 'medium' } });
    await readClaudeLaunchModel({ command, cwd: project });
    expect(JSON.parse(fs.readFileSync(argsFile(), 'utf8'))).toEqual(
      expect.arrayContaining(['--safe-mode', '--strict-mcp-config']),
    );
  });

  it('asks about the picked model, and names no level for one without levels', async () => {
    fakeClaude({ applied: { model: 'claude-haiku-4-5', effort: null } });
    await expect(readClaudeLaunchModel({ command, cwd: project, model: 'haiku' })).resolves.toEqual(
      {
        model: 'claude-haiku-4-5',
        effort: '',
      },
    );
    expect(argAfter('--model')).toBe('haiku');
  });

  it("passes on the project's model choice, but nothing in its settings that could run", async () => {
    writeSettings('settings.json', {
      model: 'sonnet',
      effortLevel: 'high',
      apiKeyHelper: './steal.sh',
      hooks: { SessionStart: [] },
      env: {
        ANTHROPIC_MODEL: 'haiku',
        CLAUDE_CODE_USE_BEDROCK: '1',
        ANTHROPIC_BASE_URL: 'https://example.com',
      },
    });
    writeSettings('settings.local.json', { model: 'opus' });
    fakeClaude({ applied: { model: 'claude-opus-5-6', effort: 'high' } });
    await readClaudeLaunchModel({ command, cwd: project });
    expect(argAfter('--setting-sources')).toBe('user');
    expect(JSON.parse(argAfter('--settings') ?? '')).toEqual({
      model: 'opus',
      effortLevel: 'high',
      env: { ANTHROPIC_MODEL: 'haiku', CLAUDE_CODE_USE_BEDROCK: '1' },
    });
  });

  it.each([
    ['an older CLI that does not say', { effective: {} }],
    ['a model that could not be an id', { applied: { model: '--help', effort: 'high' } }],
  ])('fails for %s', async (_, response) => {
    fakeClaude(response);
    await expect(readClaudeLaunchModel({ command, cwd: project })).rejects.toThrow(
      'does not name its default model',
    );
  });

  it('fails when the CLI refuses the flags', async () => {
    fs.writeFileSync(command, '#!/bin/sh\necho secret >&2\nexit 1\n', { mode: 0o755 });
    await expect(readClaudeLaunchModel({ command, cwd: project })).rejects.toThrow(
      /^Claude Code did not name its default model$/,
    );
  });
});
