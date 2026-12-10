import { createSignal } from 'solid-js';
import type { MarkupShape } from '../../lib/image-markup';
import { dataUrlOf, type SourceImage } from '../../lib/marked-image';
import { Dialog } from '../Dialog';
import { ImageMarkup } from '../ImageMarkup';

/** Comments on, and marks over, an image attached to the next chat message. */
export function MarkupDialog(props: {
  image: SourceImage;
  /** Read once: the dialog edits its own copy until Done. */
  initialShapes: MarkupShape[];
  error: string;
  saving: boolean;
  onSave: (shapes: MarkupShape[]) => void;
  onClose: () => void;
}) {
  const [shapes, setShapes] = createSignal(props.initialShapes);
  const [toolbarSlot, setToolbarSlot] = createSignal<HTMLElement>();
  return (
    <Dialog
      open
      onClose={() => props.onClose()}
      ariaLabel={`Comment on ${props.image.name}`}
      width="min(1200px, 94vw)"
      closeOnBackdrop={false}
      panelStyle={{ height: '88vh', 'max-height': '88vh', padding: '12px', gap: '8px' }}
    >
      <div class="screen-viewer-bar">
        <span class="screen-viewer-title">Comment on {props.image.name}</span>
        <span class="screen-viewer-spacer markup-slot" ref={setToolbarSlot} />
      </div>
      <ImageMarkup
        src={dataUrlOf(props.image)}
        alt={props.image.name}
        shapes={shapes()}
        onShapes={setShapes}
        toolbarSlot={toolbarSlot()}
        onExit={() => props.onClose()}
        error={props.error}
        actions={
          <>
            <button class="btn-secondary" disabled={props.saving} onClick={() => props.onClose()}>
              Cancel
            </button>
            <button
              class="btn-primary"
              disabled={props.saving}
              onClick={() => props.onSave(shapes())}
            >
              Done
            </button>
          </>
        }
      />
    </Dialog>
  );
}
