import { createSignal } from 'solid-js';
import type { MarkupShape } from '../../lib/image-markup';
import { dataUrlOf, type SourceImage } from '../../lib/marked-image';
import { Dialog } from '../Dialog';
import { ImageMarkup } from '../ImageMarkup';
import { ImageIcon } from '../icons';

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
  return (
    <Dialog
      open
      onClose={() => props.onClose()}
      ariaLabel={`Comment on ${props.image.name}`}
      width="min(1200px, 94vw)"
      fullWindow
      closeOnBackdrop={false}
      panelStyle={{
        height: '92%',
        'max-height': '92%',
        'box-sizing': 'border-box',
        padding: '0',
        overflow: 'hidden',
      }}
    >
      <div class="image-workspace">
        <ImageMarkup
          src={dataUrlOf(props.image)}
          alt={props.image.name}
          shapes={shapes()}
          onShapes={setShapes}
          onExit={() => props.onClose()}
          error={props.error}
          heading={
            <>
              <ImageIcon size={18} />
              <h2 class="image-workspace-title" title={props.image.name}>
                {props.image.name}
              </h2>
            </>
          }
          actions={(ready) => (
            <>
              <button
                type="button"
                class="markup-button"
                disabled={props.saving}
                onClick={() => props.onClose()}
              >
                Cancel
              </button>
              <button
                type="button"
                class="markup-button markup-primary"
                disabled={props.saving || !ready}
                onClick={() => props.onSave(shapes())}
              >
                {props.saving ? 'Saving…' : 'Apply to attachment'}
              </button>
            </>
          )}
        />
      </div>
    </Dialog>
  );
}
