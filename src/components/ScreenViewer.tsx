import { Show, createEffect, createMemo, on } from 'solid-js';
import type { ScreenImage, ScreenShot } from '../../electron/shared/task-screens';
import { Dialog } from './Dialog';
import { IconButton } from './IconButton';
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon } from './icons';
import { ZoomControls, ZoomStage, createViewerKeys, createZoomPan, zoomKeys } from './zoom-stage';

/** One image of a capture, as the viewer steps through them. */
export interface ViewerImage {
  /** Index of the screen it belongs to; before and after share it. */
  shot: number;
  label: string;
  side: 'Before' | 'After';
  image: ScreenImage;
}

/** Every image of a capture in viewing order: each screen's before, then its after. */
export function viewerImages(shots: ScreenShot[]): ViewerImage[] {
  return shots.flatMap((shot, index) => [
    ...(shot.before
      ? [{ shot: index, label: shot.label, side: 'Before' as const, image: shot.before }]
      : []),
    { shot: index, label: shot.label, side: 'After' as const, image: shot.after },
  ]);
}

/**
 * Full-window viewer for captured screens: arrows step through them, the wheel
 * and +/− zoom, dragging pans and 0 fits again.
 */
export function ScreenViewer(props: {
  images: ViewerImage[];
  /** The image shown; undefined keeps the viewer closed. */
  index: number | undefined;
  onIndex: (index: number | undefined) => void;
  onOpenExternal: (image: ScreenImage) => void;
}) {
  const zoom = createZoomPan();
  const current = () => (props.index === undefined ? undefined : props.images[props.index]);
  // Before and after of one screen keep the same view, so one spot can be compared.
  const shot = createMemo(() => current()?.shot);
  createEffect(on(shot, zoom.reset));
  const step = (delta: number) => {
    const count = props.images.length;
    if (props.index !== undefined && count) props.onIndex((props.index + delta + count) % count);
  };
  createViewerKeys(
    () => props.index !== undefined,
    {
      ArrowLeft: () => step(-1),
      ArrowRight: () => step(1),
      ...zoomKeys(zoom),
    },
    zoom.element,
  );
  return (
    <Dialog
      open={props.index !== undefined}
      onClose={() => props.onIndex(undefined)}
      ariaLabel="Screenshot viewer"
      width="96vw"
      fullWindow
      panelStyle={{ height: '92%', 'max-height': '92%', padding: '12px', gap: '8px' }}
    >
      <Show when={current()}>
        {(item) => (
          <>
            <div class="screen-viewer-bar">
              <IconButton
                icon={<ChevronLeftIcon />}
                title="Previous (←)"
                onClick={() => step(-1)}
              />
              <span class="screen-viewer-title">
                {item().label} · <strong>{item().side}</strong>
              </span>
              <span class="screen-viewer-count">
                {(props.index ?? 0) + 1} / {props.images.length}
              </span>
              <IconButton icon={<ChevronRightIcon />} title="Next (→)" onClick={() => step(1)} />
              <span class="screen-viewer-spacer" />
              <ZoomControls zoom={zoom} />
              <IconButton
                icon={<ExternalLinkIcon />}
                title="Open in the system viewer"
                onClick={() => props.onOpenExternal(item().image)}
              />
            </div>
            <ZoomStage
              zoom={zoom}
              src={item().image.dataUrl}
              alt={`${item().label}, ${item().side.toLowerCase()}`}
            />
            <p class="screen-viewer-hint">
              ← → step through screens · scroll or + − to zoom · drag to pan · double-click or 0 to
              fit
            </p>
          </>
        )}
      </Show>
    </Dialog>
  );
}
