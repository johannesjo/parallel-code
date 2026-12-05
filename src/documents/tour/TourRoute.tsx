import './doc-tour.css';
import { Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { createAnchorEffect } from '../../lib/floating';
import type { DocTour } from './create-doc-tour';
import { paneOf, viewOf, type TourFrame } from './create-tour-frame';
import { TourRail } from './TourRail';

interface RouteProps {
  tour: DocTour;
  /** The element the document scrolls in. */
  scroller: () => HTMLElement | undefined;
  blockElement: (index: number) => HTMLElement | null;
}

/**
 * The route of a tour that is already written, along the document's edge
 * before the tour is on: a pin starts it at its stop. Mounted while such a
 * tour is there; the document under it is untouched.
 */
export function TourRoute(props: RouteProps): JSX.Element {
  const [frame, setFrame] = createSignal<Pick<TourFrame, 'pane' | 'view'>>();
  function place(): void {
    const scroller = props.scroller();
    if (scroller) setFrame({ pane: paneOf(scroller), view: viewOf(scroller) });
  }
  createAnchorEffect(() => true, place);
  onMount(() => {
    const scroller = props.scroller();
    if (!scroller) return;
    // The pane is resized and the document grows without a scroll or a window resize.
    const observer = new ResizeObserver(place);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    onCleanup(() => observer.disconnect());
  });

  return (
    <Portal>
      <div class="doc-tour">
        <Show when={frame()}>
          {(at) => (
            <TourRail
              preview
              tour={props.tour}
              frame={at()}
              scroller={() => props.scroller()}
              blockElement={(index) => props.blockElement(index)}
            />
          )}
        </Show>
      </div>
    </Portal>
  );
}
