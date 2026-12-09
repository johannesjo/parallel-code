import { For, Show, createSignal } from 'solid-js';
import type { ChatImage } from '../../../electron/shared/agent-chat-types';
import { Dialog } from '../Dialog';
import { DialogFooter } from '../DialogFooter';
import type { ImageNote } from './image-notes';

type Area = Omit<ImageNote, 'text'>;

/** A press that moves less than this is a click on a spot, not a dragged area. */
const DRAG_MIN = 0.01;

/** Area between two points, both in fractions of the image size. */
export function areaBetween(start: [number, number], end: [number, number]): Area {
  const [x0, y0] = start;
  const [x1, y1] = end;
  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  if (w < DRAG_MIN && h < DRAG_MIN) return { x: x0, y: y0, w: 0, h: 0 };
  // A straight drag still marks an area, a thin one, rather than collapsing to a spot.
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.max(w, DRAG_MIN),
    h: Math.max(h, DRAG_MIN),
  };
}

const pct = (value: number) => `${value * 100}%`;

function Marker(props: { shape: Area; label: number }) {
  return (
    <>
      <Show when={props.shape.w > 0}>
        <span
          class="image-note-area"
          style={{
            left: pct(props.shape.x),
            top: pct(props.shape.y),
            width: pct(props.shape.w),
            height: pct(props.shape.h),
          }}
        />
      </Show>
      <span class="image-note-badge" style={{ left: pct(props.shape.x), top: pct(props.shape.y) }}>
        {props.label}
      </span>
    </>
  );
}

/** Lets the user click a spot or drag an area on an attached image and comment on it. */
export function ImageAnnotator(props: {
  image: ChatImage;
  /** Read once: the dialog edits its own copy until Done. */
  initialNotes: ImageNote[];
  error: string;
  saving: boolean;
  onSave: (notes: ImageNote[]) => void;
  onClose: () => void;
}) {
  const [notes, setNotes] = createSignal(props.initialNotes);
  const [area, setArea] = createSignal<Area>();
  const [start, setStart] = createSignal<[number, number]>();
  const [text, setText] = createSignal('');
  let input: HTMLInputElement | undefined;

  const point = (event: PointerEvent): [number, number] => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return [
      clamp((event.clientX - box.left) / box.width),
      clamp((event.clientY - box.top) / box.height),
    ];
  };
  const add = () => {
    const chosen = area();
    if (!chosen || !text().trim()) return;
    setNotes([...notes(), { ...chosen, text: text().trim() }]);
    setArea(undefined);
    setText('');
  };
  return (
    <Dialog
      open
      onClose={() => props.onClose()}
      ariaLabel={`Comment on ${props.image.name}`}
      width="min(1100px, 92vw)"
      closeOnBackdrop={false}
      panelStyle={{ 'max-height': '92vh' }}
    >
      <h2 class="image-annotator-title">Comment on {props.image.name}</h2>
      <div class="image-annotator">
        <div
          class="image-annotator-canvas"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            setStart(point(event));
            setArea(areaBetween(point(event), point(event)));
          }}
          onPointerMove={(event) => {
            const from = start();
            if (from) setArea(areaBetween(from, point(event)));
          }}
          onPointerUp={(event) => {
            const from = start();
            if (!from) return;
            setArea(areaBetween(from, point(event)));
            setStart(undefined);
            input?.focus();
          }}
          onPointerCancel={() => {
            setStart(undefined);
            setArea(undefined);
          }}
        >
          <img
            src={`data:${props.image.mediaType};base64,${props.image.data}`}
            alt=""
            draggable={false}
          />
          <For each={notes()}>{(note, index) => <Marker shape={note} label={index() + 1} />}</For>
          <Show when={area()}>
            {(shape) => <Marker shape={shape()} label={notes().length + 1} />}
          </Show>
        </div>
        <input
          ref={input}
          class="input-field"
          aria-label="Comment"
          placeholder={
            area()
              ? 'Type a comment, then press Enter'
              : 'Click a spot or drag an area to comment on it'
          }
          disabled={!area()}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            } else if (event.key === 'Escape') {
              // Drop the half-made comment, not the whole dialog.
              event.preventDefault();
              setArea(undefined);
              setText('');
            }
          }}
        />
        <ol class="image-annotator-notes">
          <For each={notes()}>
            {(note, index) => (
              <li>
                <span>{note.text}</span>
                <button
                  aria-label={`Remove comment ${index() + 1}`}
                  onClick={() => setNotes(notes().filter((_, i) => i !== index()))}
                >
                  ×
                </button>
              </li>
            )}
          </For>
        </ol>
      </div>
      <DialogFooter error={props.error}>
        <button class="btn-secondary" disabled={props.saving} onClick={() => props.onClose()}>
          Cancel
        </button>
        <button
          class="btn-primary"
          disabled={props.saving}
          onClick={() => {
            // A comment typed but not yet confirmed with Enter still counts.
            add();
            props.onSave(notes());
          }}
        >
          Done
        </button>
      </DialogFooter>
    </Dialog>
  );
}
