import { For, Show, createSignal, onMount, type JSX } from 'solid-js';
import { ChevronLeftIcon, ChevronRightIcon, SendIcon } from '../../components/icons';
import { TourRefs } from '../../components/understanding/TourCard';
import { renderInlineMarkdown } from '../../lib/inline-markdown';
import { createHighlightedMarkdown } from '../../lib/marked-shiki';
import { questionPoint, type TourNode } from '../../lib/tour-tree';
import { GO_DEEPER_QUESTION, WALK_DIAGRAM_QUESTION } from '../../lib/understanding-prompt';
import type { PushToTalk } from '../../voice/create-push-to-talk';
import type { DocTour } from './create-doc-tour';
import { MicButton } from './TourVoice';
import { answerGroups, partsOfQuestion } from './tour-notes';

const ASK_LIMITS = {
  depth: 'This thread is as deep as a tour goes. Ask from a stop further up.',
  cards: 'This tour is full. Its notes are still yours to use.',
  size: 'This tour is full. Its notes are still yours to use.',
};

/** A question as the reader put it; the two built-in ones by their button's name. */
export function questionLabel(question: string | undefined): string {
  if (!question || question === GO_DEEPER_QUESTION) return 'Go deeper';
  if (question === WALK_DIAGRAM_QUESTION) return 'Walk through diagram';
  const point = questionPoint(question);
  return point === undefined ? partsOfQuestion(question).question : `Go deeper: ${point}`;
}

/** The first card of every answer given under a card, one per question. */
const answersUnder = (node: TourNode): TourNode[] => answerGroups(node).map(([first]) => first);

/** One line to type a question into; Enter sends it. */
export function AskField(props: {
  placeholder: string;
  onAsk: (question: string) => void;
  /** Takes the focus as it appears, where asking is all its card is for. */
  autofocus?: boolean;
  /** Asking by voice, beside Send; absent while voice tours are off. */
  talk?: PushToTalk;
}): JSX.Element {
  const [text, setText] = createSignal('');
  let field: HTMLInputElement | undefined;
  onMount(() => {
    if (props.autofocus) field?.focus({ preventScroll: true });
  });
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!text().trim()) return;
    props.onAsk(text());
    setText('');
  };
  return (
    <form class="doc-tour-ask" onSubmit={submit}>
      <input
        ref={field}
        type="text"
        value={text()}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <Show when={props.talk}>{(talk) => <MicButton talk={talk()} />}</Show>
      <button type="submit" aria-label="Send question" title="Send" disabled={!text().trim()}>
        <SendIcon size={13} />
      </button>
    </form>
  );
}

function StopCard(props: { node: TourNode }): JSX.Element {
  const card = () => props.node.card;
  const body = createHighlightedMarkdown(() => card().body);
  const notes = createHighlightedMarkdown(() => card().notes);
  return (
    <>
      <Show when={props.node.question}>
        <p class="doc-tour-asked">{questionLabel(props.node.question)}</p>
      </Show>
      <h2 class="doc-tour-title">{card().title}</h2>
      <Show when={card().points?.length}>
        <ul class="doc-tour-points">
          <For each={card().points}>
            {(point) => (
              // eslint-disable-next-line solid/no-innerhtml -- renderInlineMarkdown sanitizes with DOMPurify
              <li innerHTML={renderInlineMarkdown(point)} />
            )}
          </For>
        </ul>
      </Show>
      <Show when={card().comparison}>
        {(sides) => (
          <dl class="doc-tour-sides">
            <For each={sides()}>
              {(side) => (
                <>
                  <dt>{side.label}</dt>
                  <dd>{side.text}</dd>
                </>
              )}
            </For>
          </dl>
        )}
      </Show>
      <Show when={body()}>
        {/* eslint-disable-next-line solid/no-innerhtml -- rendered and sanitized by marked-shiki */}
        <div class="doc-tour-prose" innerHTML={body()} />
      </Show>
      <Show when={notes()}>
        <details class="doc-tour-more">
          <summary>More on this</summary>
          {/* eslint-disable-next-line solid/no-innerhtml -- rendered and sanitized by marked-shiki */}
          <div class="doc-tour-prose" innerHTML={notes()} />
        </details>
      </Show>
    </>
  );
}

/**
 * What an answer rests on: a passage of the document, a line of the code, or
 * both. One that names neither says so. A stop only speaks up when its passage
 * was not found.
 */
function Provenance(props: { tour: DocTour; node: TourNode }): JSX.Element {
  const located = () => props.tour.passageOf(props.node) !== null;
  const heading = () => props.tour.headingOf(props.node);
  // Only ever a file and line the app found the answer's quoted code at.
  const cited = () => props.node.card.cited;
  return (
    <Show
      when={props.node.question !== undefined}
      fallback={
        <Show when={!located()}>
          <p class="doc-tour-origin">No passage was found for this stop.</p>
        </Show>
      }
    >
      {/* A played tour's answers come from the code, so a page lacking them says nothing. */}
      <Show when={!props.tour.played && (located() || !cited())}>
        <p class="doc-tour-origin" classList={{ 'is-unbacked': !located() }}>
          {located()
            ? `From the document${heading() ? `, under “${heading()}”` : ''}.`
            : 'No passage in the document says this.'}
        </p>
      </Show>
      <Show when={cited()}>
        {(place) => (
          <p class="doc-tour-origin">
            From the code:{' '}
            <code>
              {place().filePath}:{place().line}
            </code>
          </p>
        )}
      </Show>
    </Show>
  );
}

interface AskingProps {
  tour: DocTour;
  node: TourNode;
  talk?: PushToTalk;
  /** Asks for the walk through the diagram, narrated when the voice was playing. */
  walk?: () => void;
}

function Asking(props: AskingProps): JSX.Element {
  const c = () => props.tour.controller;
  return (
    <Show
      when={c().pendingQuestion()}
      fallback={
        <Show
          when={c().canAsk()}
          fallback={<p class="doc-tour-origin">{ASK_LIMITS[c().askLimit() || 'cards']}</p>}
        >
          <div class="doc-tour-chips">
            <For each={props.node.card.questions}>
              {(question) => (
                <button type="button" onClick={() => void c().ask(question)}>
                  {question}
                </button>
              )}
            </For>
            {/* A completed walk can be reopened from the answers on this card. */}
            <Show
              when={
                props.node.question !== WALK_DIAGRAM_QUESTION &&
                props.tour.onDiagram() &&
                !props.node.children.some((child) => child.question === WALK_DIAGRAM_QUESTION)
              }
            >
              <button
                type="button"
                onClick={() => (props.walk ? props.walk() : void props.tour.walkDiagram())}
              >
                Walk through diagram
              </button>
            </Show>
            <button type="button" onClick={() => c().goDeeper()}>
              Go deeper
            </button>
          </div>
          <AskField
            placeholder="Ask about this…"
            talk={props.talk}
            onAsk={(question) => void c().ask(question)}
          />
        </Show>
      }
    >
      {(question) => (
        <>
          <p class="doc-tour-asked">{questionLabel(question())}</p>
          <p class="doc-tour-working" role="status">
            <span class="doc-tour-dots" aria-hidden="true" />
            Answering… {c().elapsedSeconds()}s
            <button type="button" class="doc-tour-link" onClick={() => c().cancel()}>
              Cancel
            </button>
          </p>
        </>
      )}
    </Show>
  );
}

/** The card on screen: its claim, what was asked on it, and the way on. */
export function TourStop(props: AskingProps): JSX.Element {
  const c = () => props.tour.controller;
  const earlier = () => c().trail().slice(0, -1);
  const finish = () => (props.tour.notes().length > 0 ? props.tour.showNotes() : props.tour.stop());
  return (
    <>
      <Show when={earlier().length > 0}>
        <ol class="doc-tour-trail" aria-label="Where this answer comes from">
          <For each={earlier()}>
            {(node) => (
              <li>
                <button type="button" onClick={() => c().select(node.id)}>
                  {node.question === undefined ? node.card.title : questionLabel(node.question)}
                </button>
              </li>
            )}
          </For>
        </ol>
      </Show>
      {/* A played tour's page shows its stops; only their answers are the balloon's own. */}
      <Show when={!props.tour.played || props.node.question !== undefined}>
        <StopCard node={props.node} />
      </Show>
      <Show when={props.tour.played?.openRef}>
        {(open) => (
          <Show when={props.node.card.refs.length > 0}>
            <TourRefs refs={props.node.card.refs} onOpen={open()} />
          </Show>
        )}
      </Show>
      <Provenance tour={props.tour} node={props.node} />
      <Show when={answersUnder(props.node).length > 0}>
        <ul class="doc-tour-answers" aria-label="Answers on this card">
          <For each={answersUnder(props.node)}>
            {(answer) => (
              <li>
                <button type="button" onClick={() => c().select(answer.id)}>
                  {questionLabel(answer.question)}
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Asking tour={props.tour} node={props.node} talk={props.talk} walk={props.walk} />
      <Show when={c().error()}>
        <p class="doc-tour-error" role="alert">
          {c().error()}
        </p>
      </Show>
      <footer class="doc-tour-foot">
        <button
          type="button"
          class="doc-tour-round"
          aria-label="Previous"
          title="Previous (←)"
          disabled={!c().hasPrevious()}
          onClick={() => c().previous()}
        >
          <ChevronLeftIcon size={14} />
        </button>
        <Show when={!props.tour.played}>
          <button
            type="button"
            class="doc-tour-link"
            aria-pressed={props.tour.isUnclear(props.node)}
            title="Note that the document is unclear here"
            onClick={() => props.tour.toggleUnclear(props.node)}
          >
            {props.tour.isUnclear(props.node) ? 'Marked unclear' : 'Unclear in the doc'}
          </button>
        </Show>
        <button
          type="button"
          class="doc-tour-next"
          title={c().hasNext() ? 'Next (→)' : undefined}
          onClick={() => (c().hasNext() ? c().next() : finish())}
        >
          {c().hasNext() ? 'Next' : 'Finish'}
          <Show when={c().hasNext()}>
            <ChevronRightIcon size={13} />
          </Show>
        </button>
      </footer>
    </>
  );
}
