import './doc-tour.css';
import { Show, createEffect, on, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { EASE_OUT, prefersMotion } from '../../lib/reducedMotion';
import { store } from '../../store/store';
import { dismissPinnedBubbles, registerDocumentTour } from '../workspace-ui';
import type { DocTour } from './create-doc-tour';
import { TALK_KEY, createTourVoice } from './create-tour-voice';
import { EDGE, RAIL_WIDTH, createTourFrame } from './create-tour-frame';
import { focusDiagram } from './diagram-focus';
import { APP_PARTS } from './passage';
import { TourBalloon } from './TourBalloon';
import { TourRail } from './TourRail';

/** Matches `--motion-fast`: a balloon with something new in it fades in. */
const FADE_MS = 120;

/** What a click in the document is for itself, and so never a pick. */
const OWN_CLICKS = `a[href], button, input, textarea, select, summary, ${APP_PARTS}`;

interface LayerProps {
  tour: DocTour;
  /** The element the document scrolls in. */
  scroller: () => HTMLElement | undefined;
  blockElement: (index: number) => HTMLElement | null;
  /** Hands the notes' brief to whatever rewrites the document. */
  onImprove: (brief: string) => void;
  /**
   * Where the layer is put instead of the window's body: the dialog showing the
   * document, whose focus trap would otherwise keep Tab out of the balloon.
   */
  mount?: HTMLElement;
}

/** The words selected inside one block; empty when the selection reaches beyond it. */
function selectedIn(block: Element): string {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return '';
  const inside = block.contains(selection.anchorNode) && block.contains(selection.focusNode);
  return inside ? selection.toString() : '';
}

/**
 * The tour as it plays on the document: a spotlight on the passage, a speech
 * balloon tied to it, and the route along the pane's edge. Mounted while a
 * tour is on; the document under it stays scrollable and clickable.
 */
export function DocTourLayer(props: LayerProps): JSX.Element {
  let balloon: HTMLElement | undefined;
  const { frame, travel } = createTourFrame({
    tour: () => props.tour,
    scroller: () => props.scroller(),
    balloon: () => balloon,
    blockElement: (index) => props.blockElement(index),
  });
  // An agent's played tour has no spoken script yet, so it has no voice for now.
  const voiced = () => store.voiceToursEnabled && !props.tour.played;
  const tourVoice = createTourVoice(() => props.tour, voiced);
  const { player: voice, talk } = tourVoice;
  // Switched off in Settings mid-tour: the voice and the microphone stop with their controls.
  createEffect(
    on(
      voiced,
      (isOn) => {
        if (isOn) return;
        voice.pause();
        talk.cancel();
      },
      { defer: true },
    ),
  );

  /**
   * What the diagram on show lights up: the sentence the voice is saying on
   * this card, else the card's title. Nothing while a pick or the notes have the reader.
   */
  const diagramFocus = (): string | null => {
    const node = props.tour.controller.currentNode();
    if (!node || props.tour.pick() || props.tour.view() !== 'stops') return null;
    const said = voice.spoken();
    return said?.id === node.id ? said.text : node.card.title;
  };
  createEffect(() => {
    const passage = props.tour.target();
    if (!passage || !props.tour.onDiagram()) return;
    const block = props.blockElement(passage.block);
    if (!block) return;
    const text = diagramFocus();
    focusDiagram(block, text);
    // Mermaid draws after the page renders, so a stop can arrive before its diagram does.
    const drawn = new MutationObserver(() => focusDiagram(block, text));
    drawn.observe(block, { childList: true, subtree: true });
    onCleanup(() => {
      drawn.disconnect();
      focusDiagram(block, null);
    });
  });

  /** A click on a passage puts it, or the words selected in it, up for a question. */
  function onDocumentClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const block = target?.closest('[data-block-index]');
    if (!block || target?.closest(OWN_CLICKS)) return;
    const index = Number(block.getAttribute('data-block-index'));
    if (Number.isInteger(index)) props.tour.pickBlock(index, selectedIn(block));
  }

  function stepBack(): void {
    props.tour.back();
  }

  // Bound natively, not delegated: Escape has to stop at the balloon, before
  // the window's shortcuts take it for their own and close more than a step.
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      // Listening goes first: Escape drops the question, not the step.
      if (talk.listening()) talk.cancel();
      // A pinned note lies on top of the tour and goes first, as it does for the window.
      else if (!dismissPinnedBubbles()) stepBack();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const typing = event.target instanceof Element && event.target.matches('input, summary');
    if (typing) return;
    // Before the pick check: a picked passage is asked about by voice as by typing.
    if (event.key.toLowerCase() === TALK_KEY && voiced()) {
      event.preventDefault();
      if (!event.repeat) void talk.press();
      return;
    }
    if (props.tour.view() !== 'stops' || props.tour.pick()) return;
    const c = props.tour.controller;
    if (event.key === 'ArrowRight' && c.hasNext()) c.next();
    else if (event.key === 'ArrowLeft' && c.hasPrevious()) c.previous();
    else if (event.key.toLowerCase() === 'p' && voiced()) voice.toggle();
    else return;
    event.preventDefault();
  }

  /** Typing a question pauses the voice, so it does not talk over the reader's thoughts. */
  function onFocusIn(event: FocusEvent): void {
    if (event.target instanceof Element && event.target.matches('input, textarea')) voice.pause();
  }

  onMount(() => {
    balloon?.focus({ preventScroll: true });
    const scroller = props.scroller();
    scroller?.addEventListener('click', onDocumentClick);
    onCleanup(() => scroller?.removeEventListener('click', onDocumentClick));
    // With the focus in the document, the balloon's own handler never sees Escape.
    onCleanup(registerDocumentTour(stepBack));
  });

  const shown = () =>
    [props.tour.controller.currentNode()?.id, props.tour.pick(), props.tour.view()] as const;
  createEffect(
    on(
      shown,
      () => {
        if (prefersMotion())
          balloon?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
            duration: FADE_MS,
            easing: EASE_OUT,
          });
        // A view that left took the focused control with it; keep the keys on the tour.
        queueMicrotask(() => {
          if (document.activeElement === document.body) balloon?.focus({ preventScroll: true });
        });
      },
      { defer: true },
    ),
  );

  const px = (value: number) => `${value}px`;
  /** Room for the balloon in the pane, beside the route and clear of the edges; unknown until it is measured. */
  const room = () => {
    const pane = frame()?.pane;
    if (!pane) return undefined;
    return {
      width: px(Math.max(220, pane.right - pane.left - RAIL_WIDTH - EDGE * 2)),
      height: px(Math.max(160, pane.bottom - pane.top - EDGE * 2)),
    };
  };
  return (
    <Portal mount={props.mount}>
      <div class="doc-tour">
        <Show when={frame()}>
          {(f) => (
            <div
              class="doc-tour-scrim"
              style={{
                left: px(f().pane.left),
                top: px(f().pane.top),
                width: px(f().pane.right - f().pane.left),
                height: px(f().pane.bottom - f().pane.top),
              }}
            >
              <Show when={f().spot}>
                {(spot) => (
                  <div
                    class="doc-tour-hole"
                    style={{
                      transform: `translate(${px(spot().left - f().pane.left)}, ${px(spot().top - f().pane.top)})`,
                      width: px(spot().right - spot().left),
                      height: px(spot().bottom - spot().top),
                    }}
                  />
                )}
              </Show>
            </div>
          )}
        </Show>
        <svg class="doc-tour-leader" aria-hidden="true">
          {/* Hidden, not removed: showing it again replays the draw, a scroll does not. */}
          <g style={{ display: frame()?.leader ? undefined : 'none' }}>
            <path pathLength="1" d={frame()?.leader?.path ?? ''} />
            <circle
              class="doc-tour-ring"
              r="5.5"
              cx={frame()?.leader?.end.x}
              cy={frame()?.leader?.end.y}
            />
            <circle
              class="doc-tour-dot"
              r="2"
              cx={frame()?.leader?.end.x}
              cy={frame()?.leader?.end.y}
            />
          </g>
        </svg>
        <section
          ref={balloon}
          class="doc-tour-balloon"
          role="dialog"
          aria-label="Document tour"
          tabindex="-1"
          data-side={frame()?.side ?? 'docked'}
          style={{
            // Unplaced it is out of sight, not hidden: a hidden element takes no
            // focus, and the balloon takes the keys the moment it opens.
            opacity: frame() ? undefined : '0',
            'pointer-events': frame() ? undefined : 'none',
            transform: `translate(${px(frame()?.at.x ?? 0)}, ${px(frame()?.at.y ?? 0)})`,
            'max-width': room()?.width,
            'max-height': room()?.height,
          }}
          on:keydown={onKeyDown}
          on:focusin={onFocusIn}
        >
          <TourBalloon
            tour={props.tour}
            onShowPassage={travel}
            onImprove={props.onImprove}
            voice={voiced() ? tourVoice : undefined}
          />
        </section>
        <Show when={frame()}>
          {(f) => (
            <TourRail
              tour={props.tour}
              frame={f()}
              scroller={() => props.scroller()}
              blockElement={(index) => props.blockElement(index)}
              onShowPassage={travel}
            />
          )}
        </Show>
      </div>
    </Portal>
  );
}
