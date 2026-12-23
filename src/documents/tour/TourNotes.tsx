import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { CheckIcon, CopyIcon } from '../../components/icons';
import { errMessage } from '../../lib/log';
import { showNotification } from '../../store/notification';
import type { DocTour } from './create-doc-tour';
import { raisedBy, type TourNote, type TourNoteKind, type TourNoteOrigin } from './tour-notes';
import { questionLabel } from './TourStop';

const KIND_LABELS: Record<TourNoteKind, string> = {
  outdated: 'Out of date',
  missing: 'Not in the doc',
  elsewhere: 'Answered elsewhere',
  unclear: 'Unclear',
};

const RAISED_BY: Record<TourNoteOrigin, string> = {
  guide: 'Raised by the guide',
  question: 'Raised by your question',
  reader: 'Raised by you',
};

/** What a note is about, in the reader's words where it has them. */
function noteText(note: TourNote): string {
  if (note.kind === 'outdated') return `“${note.quote ?? ''}”`;
  return note.question === undefined ? note.claim : questionLabel(note.question);
}

/** Who raised a note, under which heading, and whether on a tour before this one. */
function origin(note: TourNote): string {
  const under = note.heading ? ` · under “${note.heading}”` : '';
  return `${RAISED_BY[raisedBy(note)]}${under}${note.earlier ? ' · from an earlier tour' : ''}`;
}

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
  /** What the check against the code came to, where the notes do not already show it. */
  const checked = (): string => {
    if (!props.tour.codeChecked()) return '';
    const leftOut = props.tour.unconfirmed();
    // Said in place of "nothing found": the guide did find something, and it did not hold up.
    if (leftOut > 0)
      return `Checked against the code. Findings that could not be confirmed, and so are not shown: ${leftOut}.`;
    const found = props.tour.notes().some((note) => note.kind === 'outdated');
    return found ? '' : 'Checked against the code: nothing out of date found.';
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(props.tour.brief());
    } catch (cause) {
      showNotification(`Could not copy the notes: ${errMessage(cause)}`, { tone: 'error' });
      return;
    }
    setCopied(true);
    clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), COPIED_MS);
  }

  return (
    <>
      <h2 class="doc-tour-title">Notes for the doc</h2>
      <Show when={checked()}>
        <p class="doc-tour-origin">{checked()}</p>
      </Show>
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
                    {noteText(note)}
                    <Show when={note.cite}>
                      {(cite) => (
                        <span class="doc-tour-under">
                          {note.kind === 'outdated'
                            ? `The code says: ${note.claim} `
                            : 'Answered from the code: '}
                          <code>
                            {cite().filePath}:{cite().line}
                          </code>
                        </span>
                      )}
                    </Show>
                    <span class="doc-tour-under">{origin(note)}</span>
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
          title="Ask agents for proposals on the document, with the ticked notes as the brief"
          onClick={() => props.onImprove(props.tour.brief())}
        >
          Improve the document
        </button>
      </footer>
    </>
  );
}
