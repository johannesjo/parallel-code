import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { AgentDef } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { NewTaskModelFields } from './NewTaskModelFields';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

let host: HTMLDivElement;
let dispose = () => {};
let project = 0;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
    if (channel === IPC.ListCodexModels)
      return [
        {
          slug: 'gpt-5.5',
          displayName: 'GPT-5.5',
          isDefault: true,
          defaultEffort: 'medium',
          efforts: ['low', 'medium'],
        },
        { slug: 'gpt-5.5-mini', displayName: 'GPT-5.5 mini', defaultEffort: 'low' },
      ];
    if (channel !== IPC.ReadClaudeLaunchModel) return undefined;
    return (args as { model?: string }).model === 'fable'
      ? { model: 'claude-fable-5-2', effort: 'high' }
      : { model: 'claude-opus-5-6', effort: 'medium' };
  });
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function show(command: string, options: { args?: string[]; inDocker?: boolean } = {}) {
  const agent = { id: command, name: command, command, args: options.args ?? [] };
  const [choice, setChoice] = createSignal({ model: '', effort: '' });
  // Answers are kept per project, so each test asks about its own.
  const projectPath = `/project-${++project}`;
  dispose = render(
    () => (
      <NewTaskModelFields
        agent={agent as unknown as AgentDef}
        provider={command === 'codex' ? 'codex' : 'claude'}
        projectPath={projectPath}
        projectId="project"
        inDocker={options.inDocker ?? false}
        model={choice().model}
        effort={choice().effort}
        onChange={(model, effort) => setChoice({ model, effort })}
      />
    ),
    host,
  );
  return { choice, setChoice };
}

const shown = () => [...host.querySelectorAll('button')].map((button) => button.textContent);

function menuRows(label: string): (string | null)[] {
  host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)?.click();
  return [...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.textContent);
}

it('names the model and level Claude Code runs by default, marked as such', async () => {
  show('claude');
  expect(shown()).toEqual(['Default model', 'Default']);
  await vi.waitFor(() => expect(shown()).toEqual(['Opus 5.6 (default)', 'Medium (default)']));
});

it("names a picked model's version and its own default level", async () => {
  const { setChoice } = show('claude');
  await vi.waitFor(() => expect(shown()[0]).toBe('Opus 5.6 (default)'));
  setChoice({ model: 'fable', effort: '' });
  await vi.waitFor(() => expect(shown()).toEqual(['Fable 5.2', 'High (default)']));
  expect(menuRows('Task model')[0]).toBe('Default (Opus 5.6)');
});

it('offers models and levels in separate menus, and changes one without the other', async () => {
  const { choice, setChoice } = show('claude');
  setChoice({ model: 'opus', effort: '' });
  expect(menuRows('Task reasoning')).not.toContain('opus');
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    .find((row) => row.textContent === 'High')
    ?.click();
  expect(choice()).toEqual({ model: 'opus', effort: 'high' });
  expect(menuRows('Task model')).not.toContain('High');
});

it("names Codex's default model and level", async () => {
  const { setChoice } = show('codex');
  await vi.waitFor(() => expect(shown()).toEqual(['GPT-5.5 (default)', 'Medium (default)']));
  setChoice({ model: 'gpt-5.5-mini', effort: '' });
  expect(shown()).toEqual(['GPT-5.5 mini', 'Low (default)']);
});

it('names a Codex default changed in the CLI since the panel was last open', async () => {
  show('codex');
  await vi.waitFor(() => expect(shown()[0]).toBe('GPT-5.5 (default)'));
  dispose();
  vi.mocked(invoke).mockResolvedValue([
    { slug: 'gpt-6', displayName: 'GPT-6', isDefault: true, defaultEffort: 'high' },
  ]);
  show('codex');
  await vi.waitFor(() => expect(shown()).toEqual(['GPT-6 (default)', 'High (default)']));
});

it.each([[['--profile', 'work']], [['-c', 'model="gpt-6"']]])(
  'names no Codex default when the arguments %j choose another',
  async (args) => {
    show('codex', { args });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith(IPC.ListCodexModels));
    await Promise.resolve();
    expect(shown()).toEqual(['Default model', 'Default']);
  },
);

it("shows what the agent's own arguments set as its default", async () => {
  show('claude', { args: ['--model', 'fable', '--effort', 'low'] });
  expect(shown()).toEqual(['fable (default)', 'Low (default)']);
  await vi.waitFor(() => expect(shown()).toEqual(['Fable 5.2 (default)', 'Low (default)']));
});

it('names no Claude default when the agent brings its own settings', async () => {
  show('claude', { args: ['--settings', '{"model":"haiku"}'] });
  await Promise.resolve();
  expect(shown()).toEqual(['Default model', 'Default']);
  expect(invoke).not.toHaveBeenCalledWith(IPC.ReadClaudeLaunchModel, expect.anything());
});

it("names no default for a container, whose settings are not this computer's", async () => {
  show('claude', { inDocker: true });
  await Promise.resolve();
  expect(shown()).toEqual(['Default model', 'Default']);
  expect(invoke).not.toHaveBeenCalledWith(IPC.ReadClaudeLaunchModel, expect.anything());
});

it('stays on "Default" when the CLI cannot say', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.mocked(invoke).mockRejectedValue(new Error('unknown option'));
  show('claude');
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  expect(shown()).toEqual(['Default model', 'Default']);
  warn.mockRestore();
});
