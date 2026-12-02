import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CubeCamera,
  HalfFloatType,
  Mesh,
  Points,
  PointsMaterial,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  WebGLRenderer,
} from 'three';
import type { CubeTexture, PerspectiveCamera } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { Size } from './camera';
import { createBlasts } from './explosion';
import type { Body, Planet } from './model';
import { hash } from './model';
import type { Frame, Kit, Node } from './kit';
import { createKit } from './kit';
import { dropNode, lookOf, makeNode } from './nodes';
import { BALL_VERTEX, SKY_FRAGMENT } from './shaders';

/** Draws the map. Everything else on the page works without it, should 3D be unavailable. */
export interface Stage {
  /** Fits the drawing to the window, at the screen's own pixels. */
  resize(size: Size): void;
  draw(bodies: readonly Body[], frame: Frame): void;
  /** Bursts the planet of a task that left the map, where it was last drawn. */
  burst(planet: Planet): void;
  /** Whether a burst is still going, so the map keeps drawing. */
  bursting(): boolean;
}

/**
 * The sky's clouds of colour, painted once onto a box round the camera. They never
 * change, and painting them anew for every picture would cost more than all the rest.
 */
function paintSky(renderer: WebGLRenderer): CubeTexture {
  const clouds = new ShaderMaterial({
    vertexShader: BALL_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: BackSide,
    uniforms: { uA: { value: new Color('#3b5bff') }, uB: { value: new Color('#b04bd8') } },
  });
  const dome = new SphereGeometry(900, 32, 24);
  // Half floats: the sky is so dark that whole-number shades would show as bands.
  const box = new WebGLCubeRenderTarget(512, { type: HalfFloatType });
  new CubeCamera(1, 2000, box).update(renderer, new Scene().add(new Mesh(dome, clouds)));
  clouds.dispose();
  dome.dispose();
  return box.texture;
}

/** The stars. They move with the camera, so they read as endlessly far away. */
function stars(kit: Kit): Points {
  const count = 5000;
  const places = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Spread evenly over a sphere, each in the same place every time the page opens.
    const up = hash(`a${i}`) * 2 - 1;
    const round = hash(`b${i}`) * Math.PI * 2;
    const far = 420 + hash(`c${i}`) * 300;
    const flat = Math.sqrt(1 - up * up);
    places.set([far * flat * Math.cos(round), far * up, far * flat * Math.sin(round)], i * 3);
    // Most are faint, a few bright; some a little warm, some a little cool.
    const bright = 0.25 + hash(`d${i}`) ** 6 * 2.4;
    const warm = hash(`e${i}`);
    colors.set([bright * (0.8 + 0.2 * warm), bright * 0.88, bright * (1 - 0.2 * warm)], i * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(places, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  const material = new PointsMaterial({
    size: 2.2,
    sizeAttenuation: false,
    vertexColors: true,
    map: kit.glow,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  return new Points(geometry, material);
}

/** The renderer with a soft glow round everything bright, which is most of the map's look. */
function createComposer(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) {
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  // Smoothed here: a renderer's own smoothing is lost once the picture is post-processed.
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new Vector2(1, 1), 0.55, 0.6, 0.72));
  composer.addPass(new OutputPass());
  return composer;
}

/** Keeps one node per body: builds what is new or looks different now, frees what is gone. */
function syncNodes(nodes: Map<string, Node>, bodies: readonly Body[], add: (body: Body) => Node) {
  const seen = new Set<string>();
  const current = bodies.map((body) => {
    const key = `${body.kind}:${body.id}`;
    seen.add(key);
    let node = nodes.get(key);
    if (node && node.look !== lookOf(body)) {
      dropNode(node);
      node = undefined;
    }
    if (!node) nodes.set(key, (node = add(body)));
    return { body, node };
  });
  for (const [key, node] of nodes) {
    if (seen.has(key)) continue;
    dropNode(node);
    nodes.delete(key);
  }
  return current;
}

/** Sets the map up on `canvas`. Throws where the machine offers no 3D drawing. */
export function createStage(canvas: HTMLCanvasElement, camera: PerspectiveCamera): Stage {
  // Refused where 3D would be drawn by the processor instead of a graphics card: the
  // glow alone then takes most of a second a picture and slows the whole app with it.
  const renderer = new WebGLRenderer({ canvas, failIfMajorPerformanceCaveat: true });
  const kit = createKit();
  const scene = new Scene();
  scene.background = paintSky(renderer);
  // A graphics context that was lost comes back empty. The library fills in again what
  // it draws; the sky was painted by hand, so it is painted again here.
  canvas.addEventListener('webglcontextrestored', () => {
    scene.background = paintSky(renderer);
  });
  const sky = stars(kit);
  scene.add(sky);
  const composer = createComposer(renderer, scene, camera);
  const nodes = new Map<string, Node>();
  const blasts = createBlasts(scene, kit);
  const add = (body: Body) => {
    const node = makeNode(body, kit);
    scene.add(node.root);
    return node;
  };
  let sized = '';
  return {
    resize(size) {
      // Past two device pixels per pixel the glow costs far more than it shows.
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const key = `${size.width}x${size.height}@${ratio}`;
      if (key === sized) return;
      sized = key;
      renderer.setPixelRatio(ratio);
      renderer.setSize(size.width, size.height, false);
      composer.setPixelRatio(ratio);
      composer.setSize(size.width, size.height);
    },
    draw(bodies, frame) {
      for (const { body, node } of syncNodes(nodes, bodies, add)) node.update(body, frame);
      blasts.update(frame.time);
      sky.position.copy(camera.position);
      composer.render();
    },
    burst: (planet) => blasts.add(planet),
    bursting: () => blasts.busy(),
  };
}
