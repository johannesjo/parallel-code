import { describe, expect, it } from 'vitest';
import { isAgentSupportedInMode } from './agent-support.js';

describe('isAgentSupportedInMode', () => {
  it('requires Docker for the built-in Kimi agent', () => {
    expect(isAgentSupportedInMode('kimi')).toBe(false);
    expect(isAgentSupportedInMode('kimi', false)).toBe(false);
    expect(isAgentSupportedInMode('kimi', true)).toBe(true);
  });

  it.each(['custom-kimi', 'codex', undefined])('allows native launch for %s', (id) => {
    expect(isAgentSupportedInMode(id)).toBe(true);
  });
});
