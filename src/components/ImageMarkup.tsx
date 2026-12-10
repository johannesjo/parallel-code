import { Show, createEffect, createSignal, onCleanup, useContext, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { DialogsHiddenContext, isUnderAnotherDialog } from '../lib/dialog-stack';
import {
  MARKUP_COLORS,
  drawMarkup,
  isNote,
  markupUnit,
  settle,
  type MarkupShape,
  type MarkupTool,
  type NoteShape,
  type Point,
} from '../lib/image-markup';
import { isTypingTarget } from '../lib/tour-keys';
import './image-markup.css';
import { MarkupNotes } from './MarkupNotes';
import { MarkupToolbar } from './MarkupToolbar';

/**
 * Numbered comments on spots or areas of an image, plus arrows and freehand
 * lines to point things out. The host owns the marks and the actions under them.
 */
export function ImageMarkup(props: {
  src: string;
  alt: string;
  /** Owned by the host, so leaving markup and coming back keeps the marks. */
  shapes: MarkupShape[];
  onShapes: (shapes: MarkupShape[]) => void;
  /** Where the tools go: the host's own title bar. */
  toolbarSlot: HTMLElement | undefined;
  onExit: () => void;
  /** Shown above the actions, such as a failed send. */
  error: string;
  /** Buttons under the comments, such as Send or Done. */
  actions: JSX.Element;
}) {
  const [tool, setTool] = createSignal<MarkupTool>('note');
  const [color, setColor] = createSignal<string>(MARKUP_COLORS[0].color);
  const [image, setImage] = createSignal<HTMLImageElement>();
  const [loadError, setLoadError] = createSignal('');
  const [draft, setDraft] = createSignal<MarkupShape>();
  const [focusIndex, setFocusIndex] = createSignal<number>();
  let canvas: HTMLCanvasElement | undefined;
  let stage: HTMLDivElement | undefined;

  createEffect(() => {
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
    source.src = props.src;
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
    if (event.button !== 0 || !image()) return;
    event.preventDefault();
    // Out of any comment field, so Ctrl+Z and Escape then act on the marks.
    stage?.focus({ preventScroll: true });
    canvas?.setPointerCapture?.(event.pointerId);
    const at = toImage(event);
    const current = tool();
    if (current === 'note') setDraft({ kind: 'note', from: at, to: at, text: '' });
    else if (current === 'arrow') setDraft({ kind: 'arrow', color: color(), from: at, to: at });
    else setDraft({ kind: 'pen', color: color(), points: [at] });
  };
  const extend = (event: PointerEvent) => {
    const shape = draft();
    if (!shape) return;
    const at = toImage(event);
    if (shape.kind === 'pen') setDraft({ ...shape, points: [...shape.points, at] });
    else setDraft({ ...shape, to: at });
  };
  const finish = () => {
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
      if (isUnderAnotherDialog(stage)) return;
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

  return (
    <>
      <Show when={props.toolbarSlot}>
        {(slot) => (
          <Portal mount={slot()}>
            <MarkupToolbar
              tool={tool()}
              color={color()}
              canUndo={props.shapes.length > 0}
              onTool={setTool}
              onColor={setColor}
              onUndo={undo}
            />
          </Portal>
        )}
      </Show>
      <div class="markup-body">
        <div
          ref={stage}
          // Focusable, so a comment field can hand the keyboard back to the image.
          tabIndex={-1}
          class="screen-viewer-stage markup-stage"
          onPointerDown={begin}
          onPointerMove={extend}
          onPointerUp={finish}
          onPointerCancel={() => setDraft(undefined)}
          // Keeps the keyboard in the comment field a click just opened.
          onMouseDown={(event) => event.preventDefault()}
        >
          <canvas ref={canvas} role="img" aria-label={`${props.alt}, marked up`} />
        </div>
        <MarkupNotes
          notes={notes()}
          focusIndex={focusIndex()}
          onFocused={() => setFocusIndex(undefined)}
          onText={setText}
          onRemove={remove}
          onDone={() => stage?.focus({ preventScroll: true })}
          error={props.error || loadError()}
          actions={props.actions}
        />
      </div>
    </>
  );
}
