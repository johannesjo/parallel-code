import { Show, createEffect, createSignal, onCleanup, useContext, type JSX } from 'solid-js';
import { DialogsHiddenContext, isUnderAnotherDialog } from '../lib/dialog-stack';
import {
  MARKUP_COLORS,
  drawMarkup,
  isNote,
  markupUnit,
  settle,
  type MarkupShape,
  type NoteShape,
  type Point,
} from '../lib/image-markup';
import { isTypingTarget } from '../lib/tour-keys';
import './image-markup.css';
import { MarkupNotes } from './MarkupNotes';
import { MARKUP_HINTS, MarkupToolbar, type ImageTool } from './MarkupToolbar';
import { ZoomControls, createViewerKeys, createZoomPan, zoomKeys } from './zoom-stage';

/**
 * Numbered comments on spots or areas of an image, plus arrows and freehand
 * lines to point things out. The host owns the marks and the actions under them.
 */
export function ImageMarkup(props: {
  src: string | undefined;
  alt: string;
  /** The file may still be loading or may have failed before it could be decoded. */
  sourceError?: string;
  /** Owned by the host, so leaving markup and coming back keeps the marks. */
  shapes: MarkupShape[];
  onShapes: (shapes: MarkupShape[]) => void;
  onExit: () => void;
  /** Shown above the actions, such as a failed send. */
  error: string;
  status?: string;
  /** Buttons under the comments, such as Send or Done. */
  actions: (ready: boolean) => JSX.Element;
}) {
  const [tool, setTool] = createSignal<ImageTool>('note');
  const [color, setColor] = createSignal<string>(MARKUP_COLORS[0].color);
  const [image, setImage] = createSignal<HTMLImageElement>();
  const [loadError, setLoadError] = createSignal('');
  const [draft, setDraft] = createSignal<MarkupShape>();
  const [focusIndex, setFocusIndex] = createSignal<number>();
  let canvas: HTMLCanvasElement | undefined;
  const zoom = createZoomPan();
  const stage = zoom.element;
  let drawingPointer: number | undefined;
  createViewerKeys(() => !!image(), zoomKeys(zoom), stage);

  createEffect(() => {
    const src = props.src;
    setImage(undefined);
    setLoadError('');
    setDraft(undefined);
    setFocusIndex(undefined);
    drawingPointer = undefined;
    zoom.reset();
    if (!src) return;
    const source = new Image();
    let live = true;
    onCleanup(() => (live = false));
    source.onload = () => {
      if (!live) return;
      // An SVG without its own size has nothing to draw at.
      if (source.naturalWidth && source.naturalHeight) setImage(source);
      else setLoadError('This image has no fixed size to draw on.');
    };
    source.onerror = () => live && setLoadError('Could not load the image to draw on.');
    source.src = src;
  });

  createEffect(() => {
    const source = image();
    const context = canvas?.getContext('2d');
    if (!source || !canvas || !context) return;
    // Resizing clears the canvas, so only a new image does it.
    if (canvas.width !== source.naturalWidth) canvas.width = source.naturalWidth;
    if (canvas.height !== source.naturalHeight) canvas.height = source.naturalHeight;
    const pending = draft();
    drawMarkup(context, source, pending ? [...props.shapes, pending] : props.shapes);
  });

  const notes = () => props.shapes.filter(isNote);
  const unit = () => (canvas ? markupUnit(canvas.width, canvas.height) : 2);
  const undo = () => props.onShapes(props.shapes.slice(0, -1));
  const setText = (note: NoteShape, text: string) =>
    props.onShapes(props.shapes.map((shape) => (shape === note ? { ...note, text } : shape)));
  const remove = (note: NoteShape) => props.onShapes(props.shapes.filter((s) => s !== note));

  const toImage = (event: MouseEvent): Point => {
    const box = canvas?.getBoundingClientRect();
    if (!canvas || !box?.width || !box.height) return { x: 0, y: 0 };
    const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
    return {
      x: clamp(((event.clientX - box.left) * canvas.width) / box.width, canvas.width),
      y: clamp(((event.clientY - box.top) * canvas.height) / box.height, canvas.height),
    };
  };

  const begin = (event: PointerEvent) => {
    if (event.button !== 0 || !image() || (event.pointerType === 'touch' && !event.isPrimary))
      return;
    const current = tool();
    if (current === 'pan') {
      zoom.stage.onPointerDown(event);
      return;
    }
    if (drawingPointer !== undefined) return;
    const box = canvas?.getBoundingClientRect();
    if (
      !box ||
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    )
      return;
    event.preventDefault();
    // Out of any comment field, so Ctrl+Z and Escape then act on the marks.
    stage()?.focus({ preventScroll: true });
    stage()?.setPointerCapture?.(event.pointerId);
    drawingPointer = event.pointerId;
    const at = toImage(event);
    if (current === 'note') setDraft({ kind: 'note', from: at, to: at, text: '' });
    else if (current === 'arrow') setDraft({ kind: 'arrow', color: color(), from: at, to: at });
    else setDraft({ kind: 'pen', color: color(), points: [at] });
  };
  const extend = (event: PointerEvent) => {
    if (tool() === 'pan') {
      zoom.stage.onPointerMove(event);
      return;
    }
    if (event.pointerId !== drawingPointer) return;
    const shape = draft();
    if (!shape) return;
    const at = toImage(event);
    if (shape.kind === 'pen') setDraft({ ...shape, points: [...shape.points, at] });
    else setDraft({ ...shape, to: at });
  };
  const cancel = (event: PointerEvent) => {
    zoom.stage.onPointerUp(event);
    if (event.pointerId !== drawingPointer) return;
    drawingPointer = undefined;
    setDraft(undefined);
  };
  const finish = (event: PointerEvent) => {
    zoom.stage.onPointerUp(event);
    if (event.pointerId !== drawingPointer) return;
    drawingPointer = undefined;
    const shape = draft();
    if (!shape) return;
    setDraft(undefined);
    const kept = settle(shape, unit());
    if (!kept) return;
    props.onShapes([...props.shapes, kept]);
    // A new comment wants its words next.
    if (kept.kind === 'note') setFocusIndex(notes().length - 1);
  };

  // Capture phase: Escape must leave markup before the dialog's own listener closes it.
  const hidden = useContext(DialogsHiddenContext);
  createEffect(() => {
    if (hidden()) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (isUnderAnotherDialog(stage())) return;
      const undoKey = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (event.key === 'Escape') {
        event.preventDefault();
        // A held key leaves once; its repeats must not then close the host too.
        if (!event.repeat) props.onExit();
      } else if (undoKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
      }
    };
    document.addEventListener('keydown', handler, true);
    onCleanup(() => document.removeEventListener('keydown', handler, true));
  });

  const imageError = () => props.sourceError || loadError();
  return (
    <div class="markup-body">
      <div class="markup-workspace">
        <MarkupToolbar
          tool={tool()}
          color={color()}
          canUndo={props.shapes.length > 0}
          onTool={setTool}
          onColor={setColor}
          onUndo={undo}
        />
        <div
          ref={zoom.stage.ref}
          // Focusable, so a comment field can hand the keyboard back to the image.
          tabIndex={-1}
          class="screen-viewer-stage markup-stage"
          data-tool={tool()}
          data-zoomed={zoom.view().scale > 1 ? '' : undefined}
          onWheel={(event) => {
            if (image() && drawingPointer === undefined) zoom.stage.onWheel(event);
          }}
          onPointerDown={begin}
          onPointerMove={extend}
          onPointerUp={finish}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={`${props.alt}, marked up`}
            style={{
              visibility: image() ? undefined : 'hidden',
              transform: `translate(${zoom.view().x}px, ${zoom.view().y}px) scale(${zoom.view().scale})`,
            }}
          />
          <Show when={!image()}>
            <p class="markup-stage-status" role={imageError() ? 'alert' : 'status'}>
              {imageError() || 'Loading image…'}
            </p>
          </Show>
        </div>
        <div class="image-workspace-footer">
          <p>{MARKUP_HINTS[tool()]}</p>
          <div class="image-zoom-controls" role="group" aria-label="Zoom">
            <ZoomControls zoom={zoom} disabled={!image()} />
          </div>
        </div>
      </div>
      <MarkupNotes
        notes={notes()}
        focusIndex={focusIndex()}
        onFocused={() => setFocusIndex(undefined)}
        onText={setText}
        onRemove={remove}
        onDone={() => stage()?.focus({ preventScroll: true })}
        error={props.error}
        status={props.status}
        actions={props.actions(!!image())}
      />
    </div>
  );
}
