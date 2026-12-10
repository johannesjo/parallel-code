import { Show, createEffect, createSignal, onCleanup, useContext } from 'solid-js';
import { Portal } from 'solid-js/web';
import { DialogsHiddenContext, isUnderAnotherDialog } from '../lib/dialog-stack';
import {
  MARKUP_COLORS,
  drawMarkup,
  isTooSmall,
  markupUnit,
  textSize,
  type MarkupShape,
  type MarkupTool,
  type Point,
} from '../lib/image-markup';
import { errMessage } from '../lib/log';
import { isTypingTarget } from '../lib/tour-keys';
import './image-markup.css';
import { MarkupToolbar, type CopyState } from './MarkupToolbar';

/** How long "Copied" replaces the copy button's label. */
const COPIED_MS = 1500;

/** Text being typed: where it will be drawn, and where its field sits on screen. */
interface TextDraft {
  at: Point;
  color: string;
  left: number;
  top: number;
  fontSize: number;
}

async function copyCanvas(canvas: HTMLCanvasElement): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not encode the image.');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** Draws arrows, boxes, freehand lines and text over an image and copies the result. */
export function ImageMarkup(props: {
  src: string;
  alt: string;
  /** Owned by the viewer, so leaving markup and coming back keeps the drawing. */
  shapes: MarkupShape[];
  /** Where the tools go: the viewer's own bar. */
  toolbarSlot: HTMLElement | undefined;
  onShapes: (shapes: MarkupShape[]) => void;
  onExit: () => void;
}) {
  const [tool, setTool] = createSignal<MarkupTool>('arrow');
  const [color, setColor] = createSignal<string>(MARKUP_COLORS[0].color);
  const [image, setImage] = createSignal<HTMLImageElement>();
  const [draft, setDraft] = createSignal<MarkupShape>();
  const [typing, setTyping] = createSignal<TextDraft>();
  const [text, setText] = createSignal('');
  const [copy, setCopy] = createSignal<CopyState>('idle');
  const [loadError, setLoadError] = createSignal('');
  let canvas: HTMLCanvasElement | undefined;
  let stage: HTMLDivElement | undefined;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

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

  const render = () => {
    const source = image();
    const context = canvas?.getContext('2d');
    if (!source || !canvas || !context) return;
    // Resizing clears the canvas, so only a new image does it.
    if (canvas.width !== source.naturalWidth) canvas.width = source.naturalWidth;
    if (canvas.height !== source.naturalHeight) canvas.height = source.naturalHeight;
    const pending = draft();
    drawMarkup(context, source, pending ? [...props.shapes, pending] : props.shapes);
  };
  createEffect(render);

  const unit = () => (canvas ? markupUnit(canvas.width, canvas.height) : 2);
  const add = (shape: MarkupShape) => {
    if (!isTooSmall(shape, unit())) props.onShapes([...props.shapes, shape]);
  };
  const undo = () => props.onShapes(props.shapes.slice(0, -1));

  const toImage = (event: MouseEvent): Point => {
    const box = canvas?.getBoundingClientRect();
    if (!canvas || !box?.width || !box.height) return { x: 0, y: 0 };
    const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
    return {
      x: clamp(((event.clientX - box.left) * canvas.width) / box.width, canvas.width),
      y: clamp(((event.clientY - box.top) * canvas.height) / box.height, canvas.height),
    };
  };

  const commitText = () => {
    const pending = typing();
    if (!pending) return;
    setTyping(undefined);
    add({ kind: 'text', color: pending.color, at: pending.at, text: text().trim() });
    setText('');
  };
  const cancelText = () => {
    setTyping(undefined);
    setText('');
  };
  const startText = (at: Point) => {
    commitText();
    const box = canvas?.getBoundingClientRect();
    const stageBox = stage?.getBoundingClientRect();
    if (!canvas || !box || !stageBox) return;
    const scale = box.width / canvas.width;
    const size = textSize(unit());
    // From the clamped point, so a click beside the image types at its edge, where it draws.
    // Centred on that point, as the text cursor's own hotspot is.
    setTyping({
      at: { x: at.x, y: at.y - size / 2 },
      color: color(),
      left: box.left - stageBox.left + at.x * scale,
      top: box.top - stageBox.top + (at.y - size / 2) * scale,
      fontSize: size * scale,
    });
  };

  const begin = (event: PointerEvent) => {
    if (event.button !== 0 || !image()) return;
    event.preventDefault();
    const at = toImage(event);
    const current = tool();
    if (current === 'text') return startText(at);
    canvas?.setPointerCapture?.(event.pointerId);
    setDraft(
      current === 'pen'
        ? { kind: 'pen', color: color(), points: [at] }
        : { kind: current, color: color(), from: at, to: at },
    );
  };
  const extend = (event: PointerEvent) => {
    const shape = draft();
    if (!shape) return;
    const at = toImage(event);
    if (shape.kind === 'pen') setDraft({ ...shape, points: [...shape.points, at] });
    else if (shape.kind !== 'text') setDraft({ ...shape, to: at });
  };
  const finish = () => {
    const shape = draft();
    if (!shape) return;
    setDraft(undefined);
    add(shape);
  };

  const copyImage = () => {
    commitText();
    render();
    if (!canvas) return;
    copyCanvas(canvas)
      .then(() => {
        setCopy('copied');
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => setCopy('idle'), COPIED_MS);
      })
      .catch((err: unknown) => setCopy({ error: `Could not copy: ${errMessage(err)}` }));
  };

  // Capture phase: Escape must leave markup before the dialog's own listener closes the viewer.
  const hidden = useContext(DialogsHiddenContext);
  createEffect(() => {
    if (hidden()) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (isUnderAnotherDialog(stage)) return;
      const undoKey = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (event.key === 'Escape') {
        event.preventDefault();
        props.onExit();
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
              copy={copy()}
              error={loadError()}
              canUndo={props.shapes.length > 0}
              ready={image() !== undefined}
              onTool={(next) => {
                commitText();
                setTool(next);
              }}
              onColor={setColor}
              onUndo={undo}
              onCopy={copyImage}
            />
          </Portal>
        )}
      </Show>
      <div
        ref={stage}
        class="screen-viewer-stage markup-stage"
        data-tool={tool()}
        onPointerDown={begin}
        onPointerMove={extend}
        onPointerUp={finish}
        onPointerCancel={() => setDraft(undefined)}
        // Keeps focus in the text field a click just opened.
        onMouseDown={(event) => event.preventDefault()}
      >
        <canvas ref={canvas} role="img" aria-label={`${props.alt}, marked up`} />
        <Show when={typing()} keyed>
          {(pending) => (
            <input
              ref={(element) => queueMicrotask(() => element.focus())}
              class="markup-text"
              aria-label="Text to add"
              size={Math.max(2, text().length + 1)}
              value={text()}
              style={{
                left: `${pending.left}px`,
                top: `${pending.top}px`,
                'font-size': `${pending.fontSize}px`,
                color: pending.color,
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onInput={(event) => setText(event.currentTarget.value)}
              // A field replaced by a newer click must not commit that one, and
              // switching windows keeps the text open for more typing.
              onBlur={() => typing() === pending && document.hasFocus() && commitText()}
              onKeyDown={(event) => {
                if (event.isComposing) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitText();
                } else if (event.key === 'Escape') {
                  // Drops the text, not the markup or the viewer.
                  event.preventDefault();
                  cancelText();
                }
              }}
            />
          )}
        </Show>
      </div>
    </>
  );
}
