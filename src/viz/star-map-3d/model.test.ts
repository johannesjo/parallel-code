import { describe, expect, it } from 'vitest';
import type { VizSnapshot, VizTask } from '../types';
import {
  arrange,
  byUrgency,
  layout,
  ringGap,
  vanished,
  waits,
  workOf,
  workSize,
  type LayoutContext,
  type Planet,
  type Sun,
} from './model';

/** A fresh context per call: remembered turns must not leak from one test into the next. */
const still = (): LayoutContext => ({
  travel: new Map(),
  turns: new Map(),
  ease: (_key, to) => to,
});

const task = (id: string, extra: Partial<VizTask> = {}): VizTask => ({
  id,
  name: id,
  projectId: 'p1',
  status: 'idle',
  agents: [],
  ...extra,
});

const snapshot = (tasks: VizTask[], projects = ['p1']): VizSnapshot => ({
  version: 1,
  projects: projects.map((id) => ({ id, name: id, color: '#ffd27a' })),
  tasks,
});

const planets = (bodies: ReturnType<typeof layout>) =>
  bodies.filter((b): b is Planet => b.kind === 'task');

describe('layout', () => {
  it('makes a sun per project, a planet per task and a moon per subtask', () => {
    const data = snapshot([task('a'), task('b'), task('c', { parentId: 'a' })], ['p1', 'p2']);
    const bodies = layout(data, still());
    expect(bodies.filter((b) => b.kind === 'project').map((b) => b.id)).toEqual(['p1', 'p2']);
    expect(planets(bodies).map((p) => [p.id, p.moon])).toEqual([
      ['a', false],
      ['c', true],
      ['b', false],
    ]);
  });

  it('puts the first sun in the middle', () => {
    const [sun] = layout(snapshot([]), still());
    expect([sun.x, sun.z]).toEqual([0, 0]);
  });

  it('keeps every planet on its orbit round its centre', () => {
    const data = snapshot([task('a'), task('b'), task('c', { parentId: 'a' })]);
    for (const p of planets(layout(data, still()))) {
      expect(Math.hypot(p.x - p.center.x, p.z - p.center.z)).toBeCloseTo(p.orbit, 9);
    }
  });

  it('circles a moon round its planet and a planet round its sun', () => {
    const data = snapshot([task('a'), task('c', { parentId: 'a' })]);
    const [sun, a, c] = layout(data, still()) as [Sun, Planet, Planet];
    expect(a.center).toBe(sun);
    expect(c.center).toBe(a);
    expect(c.sun).toBe(sun);
  });

  it('lets a system reach beyond its outermost planet', () => {
    const data = snapshot([task('a'), task('b'), task('c')]);
    const bodies = layout(data, still());
    const sun = bodies[0] as Sun;
    for (const p of planets(bodies)) expect(sun.reach).toBeGreaterThan(p.orbit + p.r);
  });

  it('gives a task whose parent is unknown a planet of its own', () => {
    const [, orphan] = layout(snapshot([task('x', { parentId: 'gone' })]), still()) as [
      Sun,
      Planet,
    ];
    expect(orphan.moon).toBe(false);
    expect(orphan.center.kind).toBe('project');
  });

  it('leaves out tasks of a project that does not exist', () => {
    const bodies = layout(snapshot([task('x', { projectId: 'nope' })]), still());
    expect(planets(bodies)).toEqual([]);
  });

  it('turns a working task on its orbit as it travels', () => {
    const data = snapshot([task('a', { status: 'working' })]);
    const angleAt = (radians: number) =>
      planets(layout(data, { ...still(), travel: new Map([['a', radians]]) }))[0].angle;
    expect(angleAt(1) - angleAt(0)).toBeCloseTo(1);
  });

  it('keeps the other planets at their angle when a task leaves', () => {
    const context = still();
    const angles = (tasks: VizTask[]) =>
      new Map(planets(layout(snapshot(tasks), context)).map((p) => [p.id, p.angle]));
    const before = angles([task('a'), task('b'), task('c')]);
    const after = angles([task('b'), task('c')]);
    expect(after.get('b')).toBe(before.get('b'));
    expect(after.get('c')).toBe(before.get('c'));
  });

  it('keeps a working planet at its angle when a task inside it leaves', () => {
    const context = { ...still(), travel: new Map([['b', 1]]) };
    const angleOfB = (tasks: VizTask[]) =>
      planets(layout(snapshot(tasks), context)).find((p) => p.id === 'b')?.angle;
    const before = angleOfB([task('a'), task('b', { status: 'working' })]);
    expect(angleOfB([task('b', { status: 'working' })])).toBe(before);
  });

  it('keeps the other moons at their angle when a subtask leaves', () => {
    const context = still();
    const angles = (ids: string[]) =>
      new Map(
        planets(
          layout(snapshot([task('a'), ...ids.map((id) => task(id, { parentId: 'a' }))]), context),
        ).map((p) => [p.id, p.angle]),
      );
    const before = angles(['m1', 'm2', 'm3']);
    const after = angles(['m2', 'm3']);
    expect(after.get('m2')).toBe(before.get('m2'));
    expect(after.get('m3')).toBe(before.get('m3'));
  });

  it('gives a moon that becomes a planet a spot no other planet holds', () => {
    const context = still();
    const angles = (tasks: VizTask[]) =>
      planets(layout(snapshot(tasks), context)).map((p) => p.angle);
    const moons = [task('m1', { parentId: 'a' }), task('m2', { parentId: 'a' })];
    angles([task('a'), task('b'), ...moons]);
    expect(new Set(angles([task('b'), ...moons])).size).toBe(3);
  });

  it('gives a new task a spot no other planet holds', () => {
    const context = still();
    const angles = (tasks: VizTask[]) =>
      planets(layout(snapshot(tasks), context)).map((p) => p.angle);
    angles([task('a'), task('b'), task('c')]);
    const [b, c, d] = angles([task('b'), task('c'), task('d')]);
    expect(new Set([b, c, d]).size).toBe(3);
  });

  it('gives bigger planets to tasks with more changed lines', () => {
    const data = snapshot([
      task('small', { lines: { added: 1, removed: 0 } }),
      task('big', { lines: { added: 2000, removed: 500 } }),
    ]);
    const [small, big] = planets(layout(data, still()));
    expect(big.r).toBeGreaterThan(small.r);
  });

  it('reads sizes and orbits through the ease function', () => {
    const seen: string[] = [];
    layout(snapshot([task('a')]), {
      ...still(),
      ease: (key, to) => (seen.push(key), to),
    });
    expect(seen).toEqual(expect.arrayContaining(['sun:p1:x', 'task:a:orbit', 'task:a:r']));
  });
});

describe('vanished', () => {
  it('names the planets and moons of tasks the next data no longer lists', () => {
    const before = layout(snapshot([task('a'), task('b'), task('c', { parentId: 'a' })]), still());
    const gone = vanished(before, snapshot([task('b')]));
    expect(gone.map((p) => [p.id, p.moon])).toEqual([
      ['a', false],
      ['c', true],
    ]);
  });

  it('names nothing while every task is still listed, nor a project that went', () => {
    const before = layout(snapshot([task('a')], ['p1', 'p2']), still());
    expect(vanished(before, snapshot([task('a')]))).toEqual([]);
  });
});

describe('arrange', () => {
  it('places one system in the middle', () => {
    expect(arrange([5])).toEqual([{ x: 0, z: 0, reach: 5 }]);
  });

  it('keeps systems from overlapping', () => {
    const reaches = [6, 4, 3, 5];
    const spots = arrange(reaches);
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        const gap = Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z);
        expect(gap).toBeGreaterThanOrEqual(reaches[i] + reaches[j]);
      }
    }
  });

  it('puts a second system beside the first, not a lap away', () => {
    const [, second] = arrange([6, 4]);
    // 6 + 4 reaches plus the 1.6 gap between the systems.
    expect(Math.hypot(second.x, second.z)).toBeCloseTo(11.6, 5);
  });
});

describe('waits and byUrgency', () => {
  const question = task('q', { attention: { kind: 'question', label: 'Q', since: 100 } });
  const newer = task('n', { attention: { kind: 'question', label: 'Q', since: 200 } });
  const problem = task('p', { attention: { kind: 'problem', label: 'P' } });
  const review = task('r', { attention: { kind: 'review', label: 'R' } });

  it('says a task waits when it has a reason or needs you', () => {
    expect(waits(question)).toBe(true);
    expect(waits(task('x', { status: 'needs-you' }))).toBe(true);
    expect(waits(task('y', { status: 'working' }))).toBe(false);
  });

  it('orders questions, then problems, then reviews', () => {
    expect([review, problem, question].sort(byUrgency).map((t) => t.id)).toEqual(['q', 'p', 'r']);
  });

  it('puts the newest question first', () => {
    expect([question, newer].sort(byUrgency).map((t) => t.id)).toEqual(['n', 'q']);
  });
});

describe('work moons', () => {
  const work = (id: string, since: number) => ({ id, kind: 'subagent' as const, since });
  const agent = (status: 'working' | 'exited', since: number) => ({
    id: `a${since}`,
    name: 'agent',
    status,
    work: [work(`w${since}`, since)],
  });

  it('lists the work of agents that have not exited', () => {
    const t = task('a', { agents: [agent('working', 1), agent('exited', 2)] });
    expect(workOf(t).map((w) => w.id)).toEqual(['w1']);
  });

  it('skips work with no start time', () => {
    const t = task('a', {
      agents: [{ id: 'x', name: 'x', status: 'working', work: [work('bad', Number.NaN)] }],
    });
    expect(workOf(t)).toEqual([]);
  });

  it('grows with how long it has run', () => {
    const item = work('w', 0);
    const minute = 60000;
    expect(workSize(item, 5 * minute)).toBeGreaterThan(workSize(item, 0));
    expect(workSize(item, 60 * minute)).toBeGreaterThan(workSize(item, 5 * minute));
  });

  it('stops growing after an hour', () => {
    const item = work('w', 0);
    expect(workSize(item, 3_600_000)).toBeCloseTo(workSize(item, 36_000_000), 9);
  });

  it('keeps ships further from a planet than from a moon', () => {
    expect(ringGap(false)).toBeGreaterThan(ringGap(true));
  });
});
