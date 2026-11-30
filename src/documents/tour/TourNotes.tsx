import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { CheckIcon, CopyIcon } from '../../components/icons';
import { errMessage } from '../../lib/log';
import { showNotification } from '../../store/notification';
import type { DocTour } from './create-doc-tour';
import type { TourNoteKind } from './tour-notes';
import { questionLabel } from './TourStop';

const KIND_LABELS: Record<TourNoteKind, string> = {
  missing: 'Not in the doc',
  elsewhere: 'Answered elsewhere',
  unclear: 'Unclear',
};

/** How long "Copied" stands in for the button's label. */
const COPIED_MS = 1500;

/**
 * What the reading turned up about the document, for the reader to weed out
 * and hand to an agent as the brief for a revision.
 */
export function TourNotes(props: {
  tour: DocTour;
  onImprove: (brief: string) => void;
}): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(props.tour.brief());
    } catch (cause) {
      showNotification(`Could not copy the notes: ${errMessage(cause)}`);
      return;
    }
    setCopied(true);
    clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), COPIED_MS);
  }

  return (
    <>
      <h2 class="doc-tour-title">Notes for the doc</h2>
      <Show
        when={props.tour.notes().length > 0}
        fallback={
          <p class="doc-tour-origin">
            Nothing noted yet. Ask a question or mark a stop as unclear, and it lands here.
          </p>
        }
      >
        <ul class="doc-tour-notes">
          <For each={props.tour.notes()}>
            {(note) => (
              <li>
                <label>
                  <input
                    type="checkbox"
                    checked={props.tour.isTicked(note)}
                    onChange={() => props.tour.toggleNote(note)}
                  />
                  <span>
                    <span class="doc-tour-kind" data-kind={note.kind}>
                      {KIND_LABELS[note.kind]}
                    </span>
                    {note.question === undefined ? note.claim : questionLabel(note.question)}
                    <Show when={note.heading}>
                      <span class="doc-tour-under">Under “{note.heading}”</span>
                    </Show>
                  </span>
                </label>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <footer class="doc-tour-foot">
        <button type="button" class="doc-tour-link" onClick={() => props.tour.showStops()}>
          Back to the tour
        </button>
        <button
          type="button"
          class="doc-tour-round"
          classList={{ 'is-done': copied() }}
          disabled={props.tour.tickedCount() === 0}
          aria-label={copied() ? 'Copied' : 'Copy as context'}
          title="Copy the ticked notes as a brief for any agent"
          onClick={() => void copy()}
        >
          <Show when={copied()} fallback={<CopyIcon size={13} />}>
            <CheckIcon size={13} />
          </Show>
        </button>
        <button
          type="button"
          class="doc-tour-next"
          disabled={props.tour.tickedCount() === 0}
          title="Open a rewrite of the document with the ticked notes as its brief"
          onClick={() => props.onImprove(props.tour.brief())}
        >
          Improve the document
        </button>
      </footer>
    </>
  );
}
