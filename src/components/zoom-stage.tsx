import { createEffect, createSignal, onCleanup, useContext } from 'solid-js';
import {
  FIT_VIEW,
  clampView,
  panBy,
  zoomAt,
  type ZoomBounds,
  type ZoomView,
} from '../lib/zoom-pan';
import { IconButton } from './IconButton';
import { DialogsHiddenContext, isUnderAnotherDialog } from '../lib/dialog-stack';
import { isTypingTarget } from '../lib/tour-keys';

const WHEEL_STEP = 1.1;
const KEY_STEP = 1.25;

/**
 * Runs a handler for plain key presses while the viewer is open; modified keys
 * stay app shortcuts. `within`, an element of the viewer, lets a dialog opened
 * over it keep the keys.
 */
export function createViewerKeys(
  open: () => boolean,
  keys: Record<string, () => void>,
  within?: () => Element | undefined,
) {
  // A viewer left open in a background task must not take the keys of the one on screen.
  const hidden = useContext(DialogsHiddenContext);
  createEffect(() => {
    if (!open() || hidden()) return;
    const handler = (e: KeyboardEvent) => {
      const run = keys[e.key];
      if (!run || e.metaKey || e.ctrlKey || e.altKey) return;
      // A "0" or "-" typed into a field, as in Settings opened over the viewer,
      // belongs to the field; so does a key a control already used.
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      if (e.target instanceof HTMLSelectElement || isUnderAnotherDialog(within?.())) return;
      e.preventDefault();
      run();
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });
}

/** The fitted image and stage sizes; undefined before layout, when clamping has nothing to go by. */
function boundsOf(stage: HTMLDivElement | undefined): ZoomBounds | undefined {
  const image = stage?.querySelector('img');
  if (!stage || !image?.offsetWidth || !stage.clientWidth) return undefined;
  return {
    image: { width: image.offsetWidth, height: image.offsetHeight },
    stage: { width: stage.clientWidth, height: stage.clientHeight },
  };
}

export type ZoomPan = ReturnType<typeof createZoomPan>;

/** Wheel zoom at the cursor, drag to pan and double-click to toggle, on one stage element. */
export function createZoomPan() {
  const [view, setView] = createSignal<ZoomView>(FIT_VIEW);
  let stage: HTMLDivElement | undefined;
  let drag: { x: number; y: number } | undefined;
  // Every change is clamped, so the image never leaves the stage.
  const update = (change: (v: ZoomView) => ZoomView) =>
    setView((v) => {
      const bounds = boundsOf(stage);
      return bounds ? clampView(change(v), bounds) : change(v);
    });
  const pointFrom = (e: MouseEvent) => {
    const rect = stage?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
  };
  const handlers = {
    ref: (el: HTMLDivElement) => (stage = el),
    onWheel: (e: WheelEvent) => {
      e.preventDefault();
      update((v) => zoomAt(v, e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP, pointFrom(e)));
    },
    onPointerDown: (e: PointerEvent) => {
      if (view().scale === 1) return;
      drag = { x: e.clientX, y: e.clientY };
      stage?.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: PointerEvent) => {
      if (!drag) return;
      const from = drag;
      update((v) => panBy(v, e.clientX - from.x, e.clientY - from.y));
      drag = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: () => (drag = undefined),
    onDblClick: (e: MouseEvent) =>
      update((v) => (v.scale === 1 ? zoomAt(v, 2, pointFrom(e)) : FIT_VIEW)),
  };
  const zoomBy = (factor: number) => update((v) => zoomAt(v, factor));
  return { view, reset: () => setView(FIT_VIEW), zoomBy, stage: handlers, element: () => stage };
}

/** The keys every viewer zooms with: + and = in, − out, 0 back to fit. */
export function zoomKeys(zoom: ZoomPan): Record<string, () => void> {
  return {
    '+': () => zoom.zoomBy(KEY_STEP),
    '=': () => zoom.zoomBy(KEY_STEP),
    '-': () => zoom.zoomBy(1 / KEY_STEP),
    '0': zoom.reset,
  };
}

/** Zoom out, the current zoom (click to fit) and zoom in, for a viewer's toolbar. */
export function ZoomControls(props: { zoom: ZoomPan }) {
  return (
    <>
      <IconButton icon="−" title="Zoom out (−)" onClick={() => props.zoom.zoomBy(1 / KEY_STEP)} />
      <button
        type="button"
        class="screen-viewer-zoom"
        title="Fit to window (0)"
        onClick={() => props.zoom.reset()}
      >
        {Math.round(props.zoom.view().scale * 100)}%
      </button>
      <IconButton icon="+" title="Zoom in (+)" onClick={() => props.zoom.zoomBy(KEY_STEP)} />
    </>
  );
}

/** The image, fitted to the space left and zoomed and panned by `zoom`. */
export function ZoomStage(props: { zoom: ZoomPan; src: string; alt: string }) {
  const stage = () => props.zoom.stage;
  return (
    <div
      class="screen-viewer-stage"
      data-zoomed={props.zoom.view().scale > 1 ? '' : undefined}
      ref={(el) => stage().ref(el)}
      onWheel={(e) => stage().onWheel(e)}
      onPointerDown={(e) => stage().onPointerDown(e)}
      onPointerMove={(e) => stage().onPointerMove(e)}
      onPointerUp={() => stage().onPointerUp()}
      onPointerCancel={() => stage().onPointerUp()}
      onDblClick={(e) => stage().onDblClick(e)}
    >
      <img
        src={props.src}
        alt={props.alt}
        draggable={false}
        style={{
          transform: `translate(${props.zoom.view().x}px, ${props.zoom.view().y}px) scale(${props.zoom.view().scale})`,
        }}
      />
    </div>
  );
}
