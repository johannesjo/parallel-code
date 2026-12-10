import { Match, Show, Switch, type JSX } from 'solid-js';
import { CloseIcon } from '../../components/icons';
import { rootIndexOf } from '../../lib/tour-tree';
import type { DocTour } from './create-doc-tour';
import type { TourVoice } from './create-tour-voice';
import { TourNotes } from './TourNotes';
import { AskField, TourStop } from './TourStop';
import { PlayButton, VoiceLineView } from './TourVoice';

interface BalloonProps {
  tour: DocTour;
  /** Brings the passage on show back into view. */
  onShowPassage: () => void;
  onImprove: (brief: string) => void;
  /** The narrating voice and asking by voice; absent while voice tours are off and on a played agent tour. */
  voice?: TourVoice;
}

/** What the balloon is about, said in its head: where in the document, or which view. */
function headOf(tour: DocTour): { badge: string; label: string; count?: string } {
  const c = tour.controller;
  if (tour.view() === 'notes')
    return { badge: '✓', label: 'After the tour', count: `${tour.tickedCount()} ticked` };
  if (tour.pick()) return { badge: '?', label: 'Your pick' };
  const node = c.currentNode();
  if (!node) return { badge: '·', label: 'Document tour' };
  const stop = rootIndexOf(c.tree(), node.id) + 1;
  // An agent's page numbers its sections as the badge does, so its title alone says where.
  const where = tour.played ? c.tree()[stop - 1]?.card.title : tour.headingOf(node);
  return {
    badge: node.question === undefined ? String(stop) : '↳',
    label: where ?? 'Document tour',
    count: `${stop} of ${c.tree().length}`,
  };
}

function Head(props: BalloonProps): JSX.Element {
  const head = () => headOf(props.tour);
  return (
    <header class="doc-tour-head">
      <span class="doc-tour-badge" aria-hidden="true">
        {head().badge}
      </span>
      <button
        type="button"
        class="doc-tour-where"
        title="Scroll to this passage"
        disabled={!props.tour.target()}
        onClick={() => props.onShowPassage()}
      >
        {head().label}
      </button>
      <span class="doc-tour-count">{head().count}</span>
      <Show when={props.voice}>{(voice) => <PlayButton voice={voice().player} />}</Show>
      <button
        type="button"
        class="doc-tour-round is-quiet"
        aria-label="End tour"
        title="End tour (Esc)"
        onClick={() => props.tour.stop()}
      >
        <CloseIcon size={12} />
      </button>
    </header>
  );
}

/** The reader's own passage, up for a question the tour did not plan for. */
function PickCard(props: { tour: DocTour; voice?: TourVoice }): JSX.Element {
  const c = () => props.tour.controller;
  return (
    <>
      <blockquote class="doc-tour-quote">{props.tour.pick()?.quote}</blockquote>
      <Show
        when={c().canAsk() && !c().asking()}
        fallback={
          <p class="doc-tour-origin">
            {c().asking()
              ? 'One question at a time: an answer is still on its way.'
              : 'This tour is full. Its notes are still yours to use.'}
          </p>
        }
      >
        <AskField
          autofocus
          placeholder="Ask about this passage…"
          talk={props.voice?.talk}
          onAsk={(question) => void props.tour.askAboutPick(question)}
        />
      </Show>
      <footer class="doc-tour-foot">
        <button type="button" class="doc-tour-link" onClick={() => props.tour.clearPick()}>
          Back to stop {c().step() + 1}
        </button>
      </footer>
    </>
  );
}

/** Shown from the first click on: the tour is being written, or could not be. */
function Waiting(props: { tour: DocTour }): JSX.Element {
  const c = () => props.tour.controller;
  return (
    <Show
      when={c().error()}
      fallback={
        <>
          <p class="doc-tour-working" role="status">
            <span class="inline-spinner" aria-hidden="true" />
            {props.tour.checksCode() ? 'Reading the document and the code' : 'Reading the document'}
            … {c().elapsedSeconds()}s
          </p>
          <p class="doc-tour-origin">
            The first stop appears here, on the passage it explains.
            <Show when={props.tour.checksCode()}> Checking the code takes a few minutes.</Show>
          </p>
          <footer class="doc-tour-foot">
            <button type="button" class="doc-tour-link" onClick={() => props.tour.stop()}>
              Cancel
            </button>
          </footer>
        </>
      }
    >
      <p class="doc-tour-error" role="alert">
        {c().error()}
      </p>
      <footer class="doc-tour-foot">
        <button type="button" class="doc-tour-link" onClick={() => props.tour.stop()}>
          Close
        </button>
        <button type="button" class="doc-tour-next" onClick={() => c().retry()}>
          Retry
        </button>
      </footer>
    </Show>
  );
}

/** The balloon's content: one view at a time, under a head that says where it is. */
export function TourBalloon(props: BalloonProps): JSX.Element {
  return (
    <>
      <Head {...props} />
      <Show when={props.voice}>{(voice) => <VoiceLineView voice={voice().player} />}</Show>
      <Switch fallback={<Waiting tour={props.tour} />}>
        <Match when={props.tour.view() === 'notes'}>
          <TourNotes tour={props.tour} onImprove={props.onImprove} />
        </Match>
        <Match when={props.tour.pick()}>
          <PickCard tour={props.tour} voice={props.voice} />
        </Match>
        <Match when={props.tour.controller.currentNode()}>
          {(node) => (
            <TourStop
              tour={props.tour}
              node={node()}
              talk={props.voice?.talk}
              walk={props.voice?.walk}
            />
          )}
        </Match>
      </Switch>
    </>
  );
}
