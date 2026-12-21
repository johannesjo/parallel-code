import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ipc', () => ({ invoke: vi.fn() }));

import type { AgentDef } from '../ipc/types';
import { requestedModelChoice } from './agent-model-choices';
import { invoke } from './ipc';

const agent = (name: string, command: string) =>
  ({ id: command, name, command, args: [], resume_args: [] }) as unknown as AgentDef;
const claude = agent('Claude Code', 'claude');
const codex = agent('Codex CLI', 'codex');
const openCode = agent('OpenCode', 'opencode');

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue([
    { slug: 'gpt-5', displayName: 'GPT-5', efforts: ['low', 'high'] },
    { slug: 'gpt-5-mini', displayName: 'GPT-5 mini', efforts: ['low'] },
  ]);
});

describe('requestedModelChoice', () => {
  it('is nothing when neither was asked for, whatever the agent', async () => {
    await expect(requestedModelChoice(claude, {})).resolves.toBeUndefined();
    await expect(requestedModelChoice(openCode, {})).resolves.toBeUndefined();
    await expect(requestedModelChoice(undefined, {})).resolves.toBeUndefined();
  });

  it('takes what the agent offers and leaves the rest at the agent’s own', async () => {
    await expect(requestedModelChoice(claude, { model: 'haiku', effort: 'low' })).resolves.toEqual({
      provider: 'claude',
      model: 'haiku',
      effort: 'low',
    });
    await expect(requestedModelChoice(claude, { effort: 'max' })).resolves.toEqual({
      provider: 'claude',
      model: '',
      effort: 'max',
    });
    await expect(requestedModelChoice(codex, { model: 'gpt-5-mini' })).resolves.toEqual({
      provider: 'codex',
      model: 'gpt-5-mini',
      effort: '',
    });
  });

  it('keeps what the card has where nothing else was asked for, checked together', async () => {
    const current = { model: 'gpt-5', effort: 'high' };
    await expect(requestedModelChoice(codex, {}, current)).resolves.toBeUndefined();
    await expect(requestedModelChoice(codex, { effort: 'low' }, current)).resolves.toEqual({
      provider: 'codex',
      model: 'gpt-5',
      effort: 'low',
    });
    await expect(requestedModelChoice(codex, { effort: '' }, current)).resolves.toEqual({
      provider: 'codex',
      model: 'gpt-5',
      effort: '',
    });
    await expect(requestedModelChoice(codex, { model: 'gpt-5-mini' }, current)).rejects.toThrow(
      'Codex CLI with gpt-5-mini takes no effort “high”. Valid efforts: low.',
    );
  });

  it.each([
    [
      claude,
      { model: 'gpt-5' },
      'Claude Code has no model “gpt-5”. Valid models: fable, opus, sonnet, haiku.',
    ],
    // Names are not guessed at: a near miss could be another model than the user meant.
    [
      claude,
      { model: 'Haiku' },
      'Claude Code has no model “Haiku”. Valid models: fable, opus, sonnet, haiku.',
    ],
    [
      claude,
      { effort: 'ultra' },
      'Claude Code takes no effort “ultra”. Valid efforts: low, medium, high, xhigh, max.',
    ],
    [codex, { model: 'haiku' }, 'Codex CLI has no model “haiku”. Valid models: gpt-5, gpt-5-mini.'],
    // Each Codex model lists its own levels; without a model only the shared ones are safe.
    [
      codex,
      { model: 'gpt-5-mini', effort: 'high' },
      'Codex CLI with gpt-5-mini takes no effort “high”. Valid efforts: low.',
    ],
    [codex, { effort: 'high' }, 'Codex CLI takes no effort “high”. Valid efforts: low.'],
    [
      openCode,
      { effort: 'low' },
      'OpenCode takes no model or effort here, so its tasks run with its own. Leave both out.',
    ],
    [undefined, { model: 'haiku' }, 'Creating agent not found'],
  ])(
    'refuses what the agent does not offer and names what it does: %#',
    async (def, wish, message) => {
      await expect(requestedModelChoice(def, wish)).rejects.toThrow(message);
    },
  );

  it('says so when Codex has listed no models yet', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('no cache'));
    await expect(requestedModelChoice(codex, { model: 'gpt-5' })).rejects.toThrow(
      'Codex CLI lists no models on this computer yet, so “gpt-5” cannot be chosen.',
    );
    await expect(requestedModelChoice(codex, { effort: 'low' })).rejects.toThrow(
      'Codex CLI lists no effort to choose from. Leave effort out.',
    );
  });
});
