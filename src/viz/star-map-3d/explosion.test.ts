import { CanvasTexture, Points, RingGeometry, Scene, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createBlasts } from './explosion';
import { layout, type Planet } from './model';

// No canvas outside a browser; nothing is painted here, so a stand-in will do.
const kit = {
  glow: new CanvasTexture({ width: 1, height: 1 } as HTMLCanvasElement),
  pulse: new RingGeometry(0.94, 1, 8),
};

function planetOf(id = 'a'): Planet {
  const data = {
    version: 1 as const,
    projects: [{ id: 'p1', name: 'Shop', color: '#4fa3ff' }],
    tasks: [{ id, name: id, projectId: 'p1', status: 'done' as const, agents: [] }],
  };
  const body = layout(data, { travel: new Map(), turns: new Map(), ease: (_key, to) => to }).find(
    (b): b is Planet => b.kind === 'task',
  );
  if (!body) throw new Error('no planet laid out');
  return body;
}

/** How far the furthest piece of debris is from where the planet was. */
function spread(scene: Scene): number {
  const debris = scene.getObjectsByProperty('type', 'Points')[0];
  if (!(debris instanceof Points)) throw new Error('no debris');
  const places = debris.geometry.getAttribute('position');
  let far = 0;
  for (let i = 0; i < places.count; i++) {
    far = Math.max(far, new Vector3().fromBufferAttribute(places, i).length());
  }
  return far;
}

describe('createBlasts', () => {
  it('sets off a burst where the planet was last drawn', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    const planet = planetOf();
    blasts.add(planet);
    blasts.update(5);
    expect(scene.children).toHaveLength(1);
    expect(scene.children[0].position.toArray()).toEqual([planet.x, 0, planet.z]);
    expect(blasts.busy()).toBe(true);
  });

  it('throws its debris outward as it goes on', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    blasts.add(planetOf());
    blasts.update(5);
    const early = spread(scene);
    blasts.update(5.7);
    expect(spread(scene)).toBeGreaterThan(early * 2);
  });

  it('is over within a second and a half, and leaves nothing behind', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    blasts.add(planetOf());
    blasts.update(5);
    blasts.update(6.3);
    expect(blasts.busy()).toBe(true);
    blasts.update(6.5);
    expect(blasts.busy()).toBe(false);
    expect(scene.children).toEqual([]);
  });

  it('frees what it drew with once over, but not the shapes the map shares', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    blasts.add(planetOf());
    blasts.update(5);
    const debris = scene.getObjectsByProperty('type', 'Points')[0];
    if (!(debris instanceof Points)) throw new Error('no debris');
    const freed = vi.fn();
    debris.geometry.addEventListener('dispose', freed);
    const shared = vi.fn();
    kit.pulse.addEventListener('dispose', shared);
    kit.glow.addEventListener('dispose', shared);
    blasts.update(7);
    expect(freed).toHaveBeenCalledOnce();
    expect(shared).not.toHaveBeenCalled();
  });

  it('bursts a planet once, though it is reported gone again before it is drawn', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    blasts.add(planetOf('a'));
    blasts.add(planetOf('a'));
    blasts.add(planetOf('b'));
    expect(scene.children).toHaveLength(2);
  });

  it('starts counting from the first frame it is drawn in, not from when it was added', () => {
    const scene = new Scene();
    const blasts = createBlasts(scene, kit);
    blasts.add(planetOf());
    blasts.update(100);
    blasts.update(101);
    expect(blasts.busy()).toBe(true);
  });
});
