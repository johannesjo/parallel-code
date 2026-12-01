import { Show, onCleanup, onMount } from 'solid-js';
import type { UnderstandingTourController } from '../../lib/create-understanding-tour';
import { TOUR_KEYS, isTypingTarget } from '../../lib/tour-keys';
import type { TourRef } from '../../lib/understanding-tour';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon } from '../icons';
import { askPlaceholder } from './ask-placeholder';
import { openRefInEditor } from './open-ref';
import { TourAskBar } from './TourAskBar';
import { TourCard } from './TourCard';
import { TourDeeper, questionLabel } from './TourDeeper';
import { TourFocusToggle } from './TourFocusToggle';
import { TourIconButton } from './TourIconButton';
import { TourProgress } from './TourProgress';

/**
 * A tour's card beside the diff it explains, with what reading it
 * needs: where the reader is, the card and its answers, the ask field and
 * the way on. The tour's other actions wait in its cards, one press away.
 */
export function TourFocusCard(props: {
  tour: UnderstandingTourController;
  worktreePath: string;
  /** Brings a ref up in the diff; false when the diff lacks its file. */
  show: (ref: TourRef) => boolean;
  /** Back to the tour's cards. */
  onCards: () => void;
  onClose: () => void;
}) {
  let sectionRef: HTMLElement | undefined;
  let nextRef: HTMLButtonElement | undefined;
  const roots = () => props.tour.tree();
  const parent = () => props.tour.trail().at(-2);
  const blocked = () => props.tour.asking() || !props.tour.canAsk();
  const answered = () =>
    new Set(roots().flatMap((root, index) => (root.children.length > 0 ? [index] : [])));

  function openRef(ref: TourRef): void {
    if (!props.show(ref)) openRefInEditor(props.worktreePath, ref, 'understandingTour');
  }

  // Arrow keys also scroll the diff, so they move the tour only while focus is inside it.
  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const move = TOUR_KEYS[event.key];
      if (!move || isTypingTarget(event.target)) return;
      if (!(event.target instanceof Node) || !sectionRef?.contains(event.target)) return;
      event.preventDefault();
      props.tour.navigate(move(props.tour.step(), roots().length - 1));
    };
    document.addEventListener('keydown', onKeyDown);
    onCleanup(() => document.removeEventListener('keydown', onKeyDown));
    // The view it was switched from is gone, and focus with it.
    nextRef?.focus();
  });

  return (
    <section ref={sectionRef} class="change-tour" aria-label="Agent tour">
      <div class="change-tour-top">
        <TourProgress
          subject={props.tour.subject()}
          titles={roots().map((root) => root.card.title)}
          current={props.tour.step()}
          onSelect={(index) => props.tour.navigate(index)}
          answered={answered()}
        />
        <TourFocusToggle focus onToggle={() => props.onCards()} stage="the diff" />
        <TourIconButton label="Close tour" tooltip="Close" onClick={() => props.onClose()}>
          <CloseIcon size={14} />
        </TourIconButton>
      </div>
      {/* A failed question keeps the card on screen, so its message sits above it. */}
      <Show when={props.tour.error()}>
        {(message) => (
          <p role="alert" class="understanding-alert">
            {message()}
          </p>
        )}
      </Show>
      <Show when={props.tour.currentNode()}>
        {(current) => (
          <div class="change-tour-stage">
            <Show when={parent()}>
              {(above) => (
                <p class="understanding-crumb">
                  <button
                    type="button"
                    title={`Back to: ${above().card.title}`}
                    onClick={() => props.tour.leave()}
                  >
                    ↳ {questionLabel(current().question ?? '', above().card.title)}
                  </button>
                </p>
              )}
            </Show>
            <TourCard
              card={current().card}
              onOpenRef={openRef}
              onAsk={(question) => void props.tour.ask(question)}
              asking={blocked()}
              answeredQuestions={current().children.flatMap((child) => child.question ?? [])}
              deeper={
                <TourDeeper
                  answers={current().children}
                  pendingQuestion={props.tour.pendingQuestion()}
                  parentTitle={current().card.title}
                  onSelect={(id) => props.tour.select(id)}
                />
              }
            />
          </div>
        )}
      </Show>
      <div class="change-tour-ask">
        <TourAskBar
          disabled={blocked()}
          asking={props.tour.asking()}
          placeholder={askPlaceholder(props.tour, false)}
          onAsk={(question) => void props.tour.ask(question)}
          onGoDeeper={() => props.tour.goDeeper()}
          onCancel={() => props.tour.cancel()}
        />
      </div>
      <div class="change-tour-nav">
        <button
          class="review-control btn-with-icon"
          disabled={!props.tour.hasPrevious()}
          onClick={() => props.tour.previous()}
        >
          <ChevronLeftIcon size={12} />
          Previous
        </button>
        <button
          ref={nextRef}
          class="review-control change-tour-next btn-with-icon"
          title="Arrow keys navigate while the tour has focus"
          onClick={() => (props.tour.hasNext() ? props.tour.next() : props.onClose())}
        >
          {props.tour.hasNext() ? 'Next' : 'Finish tour'}
          {props.tour.hasNext() ? <ChevronRightIcon size={12} /> : <CheckIcon size={12} />}
        </button>
      </div>
    </section>
  );
}
