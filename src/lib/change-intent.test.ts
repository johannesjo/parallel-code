import { describe, expect, it } from 'vitest';
import { intentSection } from './change-intent';

/** The JSON object on the line after the section's introduction. */
function intentOf(section: string): Record<string, string> {
  return JSON.parse(section.trim().split('\n')[1]) as Record<string, string>;
}

describe('intentSection', () => {
  it('quotes each part the task has, trimmed, and leaves the rest out', () => {
    expect(intentOf(intentSection({ request: '  Retry uploads\n', commits: ['fix: a'] }))).toEqual({
      request: 'Retry uploads',
      commits: 'fix: a',
    });
  });

  it('shortens a part over its cap and marks the cut', () => {
    const { request, plan, commits } = intentOf(
      intentSection({
        request: 'r'.repeat(5_000),
        plan: 'p'.repeat(20_000),
        commits: ['c'.repeat(4_000), 'd'.repeat(4_000)],
      }),
    );
    expect(request).toBe(`${'r'.repeat(3_999)}…`);
    expect(plan).toBe(`${'p'.repeat(15_999)}…`);
    expect(commits).toHaveLength(6_000);
    expect(commits.endsWith('d…')).toBe(true);
  });

  it('adds nothing when the task says nothing about why', () => {
    expect(intentSection(undefined)).toBe('');
    expect(intentSection({ request: ' ', plan: '', commits: [] })).toBe('');
  });
});
