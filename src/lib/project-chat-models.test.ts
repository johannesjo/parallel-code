import { describe, expect, it } from 'vitest';
import { frontDeskChoice, restoreProjectChatModels, strategistChoice } from './project-chat-models';

describe('frontDeskChoice', () => {
  it('runs Sonnet at low effort for Claude, and Codex’s own model at low reasoning', () => {
    expect(frontDeskChoice('claude', undefined)).toEqual({ model: 'sonnet', effort: 'low' });
    expect(frontDeskChoice('codex', undefined)).toEqual({ model: '', effort: 'low' });
  });

  it('uses the project’s choice for that provider only', () => {
    const saved = { frontDesk: { claude: { model: 'opus', effort: 'medium' } } };
    expect(frontDeskChoice('claude', saved)).toEqual({ model: 'opus', effort: 'medium' });
    expect(frontDeskChoice('codex', saved)).toEqual({ model: '', effort: 'low' });
  });
});

describe('strategistChoice', () => {
  it('asks the front desk’s own provider at high effort', () => {
    expect(strategistChoice('claude', undefined)).toEqual({
      agent: 'claude',
      model: 'opus',
      effort: 'high',
    });
    expect(strategistChoice('codex', undefined)).toEqual({
      agent: 'codex',
      model: '',
      effort: 'high',
    });
  });

  it('asks Claude for an agent that cannot answer consults, and a saved choice across providers', () => {
    expect(strategistChoice(undefined, undefined).agent).toBe('claude');
    const saved = { strategist: { agent: 'claude' as const, model: 'fable', effort: 'xhigh' } };
    expect(strategistChoice('codex', saved)).toEqual(saved.strategist);
  });
});

describe('restoreProjectChatModels', () => {
  it('keeps valid choices, including the CLI default', () => {
    const saved = {
      frontDesk: { claude: { model: 'haiku', effort: '' }, codex: { model: '', effort: 'medium' } },
      strategist: { agent: 'codex', model: 'gpt-6.2-astra', effort: 'high' },
    };
    expect(restoreProjectChatModels(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it('drops what a CLI would not accept', () => {
    expect(
      restoreProjectChatModels({
        frontDesk: { claude: { model: '--dangerous', effort: 'low' }, codex: { model: 'x' } },
        strategist: { agent: 'copilot', model: '', effort: 'high' },
      }),
    ).toBeUndefined();
    expect(
      restoreProjectChatModels({ strategist: { agent: 'claude', model: 'opus', effort: 'turbo' } }),
    ).toBeUndefined();
  });

  it('reads nothing from a missing or malformed value', () => {
    for (const value of [undefined, null, 'opus', 1, [], {}, { frontDesk: 'x' }])
      expect(restoreProjectChatModels(value)).toBeUndefined();
  });
});
