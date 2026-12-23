import { For, Show, createEffect, type JSX } from 'solid-js';
import { renderInlineMarkdown } from '../../lib/inline-markdown';
import { createHighlightedMarkdown } from '../../lib/marked-shiki';
import { renderMermaidIn } from '../../lib/mermaid';
import { theme } from '../../lib/theme';
import type { TourCard as TourCardData, TourRef, TourTone } from '../../lib/understanding-tour';
import { FileIcon } from '../icons';

/** Tone colour per card; `neutral` and `mechanical` carry no accent. */
const TONE_COLOR: Record<TourTone, string> = {
  neutral: theme.border,
  important: theme.accent,
  risk: theme.warning,
  uncertainty: theme.warning,
  mechanical: theme.border,
};

const WARNED: readonly TourTone[] = ['risk', 'uncertainty'];

function refLabel(ref: TourRef): string {
  if (ref.line === undefined) return ref.filePath;
  return ref.endLine === undefined
    ? `${ref.filePath}:${ref.line}`
    : `${ref.filePath}:${ref.line}-${ref.endLine}`;
}

/** Marks a ref chip as a place in the codebase rather than a word. */
function FileGlyph() {
  return <FileIcon size={9} height={11} />;
}

/** A card's places in the code, each opened for the reader to check the claim. */
export function TourRefs(props: { refs: TourRef[]; onOpen: (ref: TourRef) => void }) {
  return (
    <div class="understanding-refs">
      <For each={props.refs}>
        {(ref) => (
          <button class="understanding-ref" type="button" onClick={() => props.onOpen(ref)}>
            <FileGlyph />
            {refLabel(ref)}
          </button>
        )}
      </For>
    </div>
  );
}

/**
 * One tour card: label, title, optional evidence (diagram or comparison),
 * markdown body, a slide's points and notes, source quote, why-it-matters, refs.
 * `data-form` lets the stylesheet give a takeaway, comparison or flow card its
 * own shape.
 */
export function TourCard(props: {
  card: TourCardData;
  onOpenRef?: (ref: TourRef) => void;
  onAsk?: (question: string) => void;
  asking?: boolean;
  answeredQuestions?: string[];
  /** Sections the tour left out; the dialog passes them to the last card only. */
  omitted?: string[];
  /**
   * Digging into one point of a slide. `open` says the point already has an
   * answer under the card, which `onPoint` then shows instead of asking again.
   */
  points?: {
    open: (point: string) => boolean;
    /** Asking is impossible right now; points with an answer stay usable. */
    disabled: boolean;
    onPoint: (point: string) => void;
  };
  /** The answers under this card, listed after its own content. */
  deeper?: JSX.Element;
  /** Shown only as context beside the card on screen, so nothing in it acts. */
  inert?: boolean;
}) {
  const bodyHtml = createHighlightedMarkdown(() => props.card.body);
  const notesHtml = createHighlightedMarkdown(() => props.card.notes);
  const tone = () => props.card.tone;
  const warned = () => WARNED.includes(tone());
  const questions = () =>
    (props.card.questions ?? []).filter((question) => !props.answeredQuestions?.includes(question));
  let mermaidHost: HTMLDivElement | undefined;

  // The host is reused across cards, so the previous diagram's rendered SVG is
  // replaced by the new source before rendering. The source stays as the
  // element's text so a Mermaid failure leaves readable text, not a blank box.
  createEffect(() => {
    const diagram = props.card.diagram;
    const block = mermaidHost?.firstElementChild;
    if (!(block instanceof HTMLElement) || diagram?.kind !== 'mermaid') return;
    block.classList.remove('mermaid-rendered');
    block.textContent = diagram.source;
    renderMermaidIn(mermaidHost, 'understanding');
  });

  return (
    <article
      class="understanding-card"
      inert={props.inert}
      data-tone={tone()}
      data-form={props.card.form}
      aria-label={props.card.title}
      // Every tone reads at full contrast; a mechanical card's low priority
      // shows in its muted label and plain rule, not in dimmed prose.
      style={{ '--tour-tone': TONE_COLOR[tone()], color: theme.fg }}
    >
      <p
        class="understanding-card-label"
        style={{
          color: warned()
            ? theme.warning
            : tone() === 'important'
              ? theme.accentLabel
              : theme.fgMuted,
        }}
      >
        {warned() ? '⚠ ' : ''}
        {props.card.label}
      </p>
      <h2 class="understanding-card-title">{props.card.title}</h2>
      <Show when={props.card.diagram}>
        {(diagram) => (
          <Show
            when={diagram().kind === 'mermaid'}
            fallback={<pre class="understanding-diagram">{diagram().source}</pre>}
          >
            <div ref={mermaidHost}>
              <div class="mermaid-block" data-mermaid={diagram().source} />
            </div>
          </Show>
        )}
      </Show>
      <Show when={props.card.comparison}>
        {(sides) => (
          <div class="understanding-compare">
            <For each={sides()}>
              {(side) => (
                <section class="understanding-compare-side">
                  <p class="understanding-card-label" style={{ color: theme.fgMuted }}>
                    {side.label}
                  </p>
                  <p class="understanding-compare-text">{side.text}</p>
                </section>
              )}
            </For>
          </div>
        )}
      </Show>
      <Show when={props.card.body}>
        <div
          class="understanding-body plan-markdown"
          // eslint-disable-next-line solid/no-innerhtml -- createHighlightedMarkdown sanitizes with DOMPurify
          innerHTML={bodyHtml()}
        />
      </Show>
      <Show when={props.card.points}>
        {(points) => (
          <ul class="understanding-points">
            <For each={points()}>
              {(point) => {
                const open = () => props.points?.open(point) ?? false;
                return (
                  <li data-open={open() ? '' : undefined}>
                    <span
                      // eslint-disable-next-line solid/no-innerhtml -- renderInlineMarkdown sanitizes with DOMPurify
                      innerHTML={renderInlineMarkdown(point)}
                    />
                    {/* Always laid out, shown on hover or when an answer exists,
                        so the text never moves when it appears. */}
                    <Show when={props.points}>
                      {(dig) => (
                        <button
                          type="button"
                          class="understanding-point-dig"
                          aria-label={
                            open() ? `Open the answer on: ${point}` : `Go deeper on: ${point}`
                          }
                          title={open() ? 'Open the answer' : 'Go deeper on this point'}
                          disabled={!open() && dig().disabled}
                          onClick={() => dig().onPoint(point)}
                        >
                          ›
                        </button>
                      )}
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        )}
      </Show>
      {/* Speaker notes: the reasoning behind the slide, one click away. */}
      <Show when={props.card.notes}>
        <details class="understanding-source understanding-notes">
          <summary>Notes</summary>
          <div
            class="understanding-notes-body plan-markdown"
            // eslint-disable-next-line solid/no-innerhtml -- createHighlightedMarkdown sanitizes with DOMPurify
            innerHTML={notesHtml()}
          />
        </details>
      </Show>
      {/* Collapsed: the quote answers "where does it say that?" without adding
          a second body to read. groundTour() already checked it is verbatim. */}
      <Show when={props.card.source}>
        {(source) => (
          <details class="understanding-source">
            <summary>Source</summary>
            <blockquote>{source()}</blockquote>
          </details>
        )}
      </Show>
      <Show when={props.card.whyItMatters}>
        {(why) => (
          <div class="understanding-why">
            <p class="understanding-card-label" style={{ color: theme.fgMuted }}>
              Why this matters
            </p>
            <p class="understanding-why-text">{why()}</p>
          </div>
        )}
      </Show>
      <Show when={props.card.refs.length > 0 && props.onOpenRef}>
        {(open) => <TourRefs refs={props.card.refs} onOpen={open()} />}
      </Show>
      <Show when={props.omitted?.length}>
        <p class="understanding-omitted" style={{ color: theme.fgMuted }}>
          Not covered: {props.omitted?.join(', ')}
        </p>
      </Show>
      {props.deeper}
      <Show when={props.onAsk && questions().length > 0}>
        <div class="tour-questions" role="group" aria-label="Explore this card">
          <For each={questions()}>
            {(question) => (
              <button
                type="button"
                class="tour-question"
                disabled={props.asking}
                onClick={() => props.onAsk?.(question)}
              >
                <span aria-hidden="true">↳</span>
                <span>{question}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </article>
  );
}
