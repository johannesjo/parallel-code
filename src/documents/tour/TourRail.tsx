import { Index, Show, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { NoteIcon } from '../../components/icons';
import { rootIndexOf } from '../../lib/tour-tree';
import type { DocTour } from './create-doc-tour';
import { RAIL_WIDTH, type TourFrame } from './create-tour-frame';
import { railTops } from './placement';

const PIN_SIZE = 20;
/** Tops of neighbouring pins keep this far apart. */
const PIN_SPACING = 24;
const TRACK_INSET = 12;
/** Room at the rail's foot for the notes button. */
const FOOT = 44;

interface RailProps {
  tour: DocTour;
  frame: Pick<TourFrame, 'pane' | 'view'>;
  scroller: () => HTMLElement | undefined;
  blockElement: (index: number) => HTMLElement | null;
  /** Brings the passage on show back into view; before the tour none is on show. */
  onShowPassage?: () => void;
  /** Before the tour: the route of one already written, where a pin starts it at its stop. */
  preview?: boolean;
}

/**
 * The tour's route along the document's edge: a pin per stop where its passage
 * sits, the part of the document in view, and the notes gathered so far.
 */
export function TourRail(props: RailProps): JSX.Element {
  const [places, setPlaces] = createSignal<(number | null)[]>([]);
  const stops = () => (props.preview ? props.tour.route() : props.tour.stops());

  /** Each stop's place in the document, as a share of its length. */
  function measure(): void {
    const scroller = props.scroller();
    if (!scroller) return;
    const start = scroller.getBoundingClientRect().top - scroller.scrollTop;
    setPlaces(
      stops().map(({ passage }) => {
        const block = passage && props.blockElement(passage.block);
        return block ? (block.getBoundingClientRect().top - start) / scroller.scrollHeight : null;
      }),
    );
  }
  createEffect(measure);
  onMount(() => {
    const scroller = props.scroller();
    if (!scroller) return;
    // The pane's size and the document's length both move the stops along the rail.
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    onCleanup(() => observer.disconnect());
  });

  const height = () => props.frame.pane.bottom - props.frame.pane.top;
  const track = () => Math.max(0, height() - TRACK_INSET * 2 - FOOT - PIN_SIZE);
  const tops = () => railTops(places(), track(), PIN_SPACING);
  const current = () => {
    const node = props.tour.controller.currentNode();
    return node ? rootIndexOf(props.tour.controller.tree(), node.id) : -1;
  };
  // The notes belong to the tour on screen; its route alone says nothing of them.
  const noted = (stop: number) =>
    !props.preview && props.tour.notes().some((note) => note.stop === stop);
  const onNotes = () => props.tour.view() === 'notes';
  const onStop = (stop: number) => !props.preview && !onNotes() && current() === stop;
  function visit(nodeId: string): void {
    if (props.preview) return props.tour.startAt(nodeId);
    props.tour.goTo(nodeId);
    props.onShowPassage?.();
  }

  return (
    <nav
      class="doc-tour-rail"
      aria-label="Tour route"
      style={{
        left: `${props.frame.pane.right - RAIL_WIDTH}px`,
        top: `${props.frame.pane.top}px`,
        height: `${height()}px`,
      }}
    >
      <span class="doc-tour-track" style={{ bottom: `${FOOT + TRACK_INSET}px` }} />
      <span
        class="doc-tour-view"
        style={{
          top: `${TRACK_INSET + props.frame.view.top * (track() + PIN_SIZE)}px`,
          height: `${props.frame.view.height * (track() + PIN_SIZE)}px`,
        }}
      />
      {/* By position: an answer rebuilds the stops, and a pin with the focus must keep it. */}
      <Index each={stops()}>
        {(stop, index) => (
          <button
            type="button"
            class="doc-tour-pin"
            classList={{ 'has-note': noted(index) }}
            aria-current={onStop(index) ? 'step' : undefined}
            aria-label={`${props.preview ? 'Start the tour at stop' : 'Stop'} ${index + 1}: ${stop().node.card.title}`}
            title={stop().node.card.title}
            style={{ top: `${TRACK_INSET + (tops()[index] ?? 0)}px` }}
            onClick={() => visit(stop().node.id)}
          >
            {index + 1}
          </button>
        )}
      </Index>
      {/* Its room at the foot stays, so no pin moves when the tour starts. A played
          tour's page is made of its cards, so nothing on it can be noted for a rewrite. */}
      <Show when={!props.preview && !props.tour.played}>
        <button
          type="button"
          class="doc-tour-notes-btn"
          classList={{ 'is-empty': props.tour.notes().length === 0 }}
          aria-pressed={onNotes()}
          aria-label={`Notes for the doc: ${props.tour.notes().length}`}
          title="Notes for the doc"
          onClick={() => (onNotes() ? props.tour.showStops() : props.tour.showNotes())}
        >
          <NoteIcon size={13} />
          <span>{props.tour.notes().length}</span>
        </button>
      </Show>
    </nav>
  );
}
