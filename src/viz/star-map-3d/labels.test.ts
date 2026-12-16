import { describe, expect, it } from 'vitest';
import type { VizProject, VizTask } from '../types';
import type { Spot } from './camera';
import { age, declutter, labelText, named, rankOf, type LabelSpec } from './labels';
import type { Planet, Sun } from './model';

const project: VizProject = { id: 'p', name: 'Shop', color: '#fff' };
const sun = { kind: 'project', id: 'p', item: project } as Sun;
const body = (item: Partial<VizTask>, moon = false) =>
  ({ kind: 'task', id: 't', moon, item: { id: 't', name: 'Fix', agents: [], ...item } }) as Planet;

describe('rankOf', () => {
  it('ranks what is lit first, then projects, waiting tasks, working tasks, the rest', () => {
    expect(rankOf(body({ status: 'idle' }), true)).toBe(0);
    expect(rankOf(sun, false)).toBe(1);
    expect(rankOf(body({ status: 'needs-you' }), false)).toBe(2);
    expect(rankOf(body({ status: 'working' }), false)).toBe(3);
    expect(rankOf(body({ status: 'done' }), false)).toBe(4);
  });
});

describe('named', () => {
  const spot = (r: number): Spot => ({ x: 0, y: 0, r });
  it('always names what matters, however small', () => {
    expect(named(body({}), 2, spot(0.1))).toBe(true);
  });
  it('names other tasks once they are more than a speck', () => {
    expect(named(body({}), 4, spot(2))).toBe(false);
    expect(named(body({}), 4, spot(3))).toBe(true);
  });
  it('names moons only up close', () => {
    expect(named(body({}, true), 4, spot(4))).toBe(false);
    expect(named(body({}, true), 4, spot(7))).toBe(true);
  });
});

describe('declutter', () => {
  const size = { width: 800, height: 600 };
  const spec = (key: string, rank: number, x: number, y = 300): LabelSpec => ({
    key,
    rank,
    spot: { x, y, r: 10 },
    width: 80,
    height: 16,
    below: false,
  });

  it('writes a name to the right of its body', () => {
    expect(declutter([spec('a', 3, 100)], size).get('a')).toEqual({ left: 120, top: 292 });
  });

  it('lets the higher-ranked name keep a contested place', () => {
    const places = declutter([spec('low', 4, 100), spec('high', 3, 100)], size);
    expect(places.get('high')?.left).toBe(120);
    // The loser tries the left side, which is free.
    expect(places.get('low')?.left).toBe(100 - 10 - 10 - 80);
  });

  it('hides a loser with no free side', () => {
    const places = declutter([spec('a', 3, 100), spec('b', 4, 100), spec('c', 4, 100)], size);
    expect([...places.keys()].sort()).toEqual(['a', 'b']);
  });

  it('forces a project name to show even when it collides', () => {
    const forced = { ...spec('project', 1, 100), below: true };
    const places = declutter([spec('a', 0, 100, 330), spec('b', 0, 100, 330), forced], size);
    expect(places.has('project')).toBe(true);
  });

  it('skips names wholly outside the window', () => {
    const places = declutter([spec('gone', 3, 5000), spec('left', 3, -500)], size);
    expect(places.size).toBe(0);
  });
});

describe('age', () => {
  const minute = 60_000;
  it('says how long ago in the fewest words', () => {
    expect(age(0, 30_000)).toBe('now');
    expect(age(0, 12 * minute)).toBe('12m');
    expect(age(0, 3 * 60 * minute)).toBe('3h');
    expect(age(0, 50 * 60 * minute)).toBe('2d');
  });
  it('treats a time in the future as now', () => {
    expect(age(10 * minute, 0)).toBe('now');
  });
});

describe('labelText', () => {
  it('cuts a long name to 30 characters with an ellipsis', () => {
    const { name } = labelText(body({ name: 'x'.repeat(50) }), false, 0);
    expect(name).toBe('x'.repeat(29) + '…');
  });
  it('allows 60 characters for the one looked at', () => {
    const { name } = labelText(body({ name: 'x'.repeat(50) }), true, 0);
    expect(name).toBe('x'.repeat(50));
  });
  it('adds why and since when for a task that waits', () => {
    const attention = { kind: 'question' as const, label: 'Approve request', since: 0 };
    expect(labelText(body({ attention }), false, 5 * 60_000).why).toBe('Approve request · 5m');
  });
  it('has no reason for a project', () => {
    expect(labelText(sun, false, 0)).toEqual({ name: 'Shop', why: '' });
  });
});
