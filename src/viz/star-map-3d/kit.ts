import {
  AdditiveBlending,
  CanvasTexture,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
} from 'three';
import type { Color, Object3D, PerspectiveCamera } from 'three';
import type { Body, Planet } from './model';

/** What one frame is drawn with. */
export interface Frame {
  /** Seconds since the page opened; stands still under reduced motion. */
  time: number;
  /** Task id → seconds it has spent working, which is how far it has travelled. */
  phase: ReadonlyMap<string, number>;
  /** The clock, in milliseconds since 1970, for how long work has run. */
  now: number;
  camera: PerspectiveCamera;
  /** Whether a body is picked or pointed at: its orbit stands out, to follow it round. */
  traced: (body: Body) => boolean;
}

/** One body's shapes on the stage. Built for one look of it, moved every frame. */
export interface Node {
  /** Everything that decides which shapes it has; a body whose look changes is built anew. */
  look: string;
  root: Object3D;
  update(body: Body, frame: Frame): void;
}

/** Shapes and the one texture every node shares; made once. */
export interface Kit {
  ball: SphereGeometry;
  orbit: RingGeometry;
  band: RingGeometry;
  pulse: RingGeometry;
  beam: PlaneGeometry;
  glow: CanvasTexture;
}

function glowTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('No 2D canvas to paint the glow on');
  const fade = pen.createRadialGradient(128, 128, 0, 128, 128, 128);
  fade.addColorStop(0, 'rgba(255,255,255,1)');
  fade.addColorStop(0.12, 'rgba(255,255,255,.55)');
  fade.addColorStop(0.4, 'rgba(255,255,255,.12)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  pen.fillStyle = fade;
  pen.fillRect(0, 0, 256, 256);
  return new CanvasTexture(canvas);
}

export function createKit(): Kit {
  return {
    ball: new SphereGeometry(1, 64, 40),
    // Wide enough for a wake; the line itself is drawn within it (see ORBIT_FRAGMENT).
    orbit: new RingGeometry(0.8, 1.2, 160, 1),
    band: new RingGeometry(1.5, 1.68, 96),
    pulse: new RingGeometry(0.94, 1, 96),
    // Stands on its lower edge, so it turns about its foot.
    beam: new PlaneGeometry(0.3, 9).translate(0, 4.5, 0),
    glow: glowTexture(),
  };
}

export const LIGHT = { blending: AdditiveBlending, transparent: true, depthWrite: false } as const;
export const FLAT = -Math.PI / 2; // lays a shape drawn upright down on the plane of the orbits

export function glow(kit: Pick<Kit, 'glow'>, color: Color | string, opacity: number): Sprite {
  return new Sprite(new SpriteMaterial({ map: kit.glow, color, opacity, ...LIGHT }));
}

/** One of a planet's shapes: made once, then moved and lit every frame. */
export type Part = (planet: Planet, frame: Frame) => void;
