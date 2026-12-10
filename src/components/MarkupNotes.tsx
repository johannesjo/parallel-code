import { Index, Show, createEffect, type JSX } from 'solid-js';
import type { NoteShape } from '../lib/image-markup';
import { CloseIcon, CommentIcon } from './icons';

/** The numbered comments beside the image, each editable, with the host's actions below. */
export function MarkupNotes(props: {
  notes: NoteShape[];
  /** The comment whose field takes the keyboard next, as just placed on the image. */
  focusIndex: number | undefined;
  onFocused: () => void;
  onText: (note: NoteShape, text: string) => void;
  onRemove: (note: NoteShape) => void;
  /** A comment finished with Enter or Escape; the keyboard goes back to the image. */
  onDone: () => void;
  error: string;
  status?: string;
  actions: JSX.Element;
}) {
  return (
    <aside class="markup-notes" aria-label="Comments">
      <div class="markup-notes-heading">
        <CommentIcon />
        <h3>Comments</h3>
        <span aria-label={`${props.notes.length} comments`}>{props.notes.length}</span>
      </div>
      <Show
        when={props.notes.length}
        fallback={<p class="markup-notes-hint">Comments you place on the image appear here.</p>}
      >
        <ol>
          <Index each={props.notes}>
            {(note, index) => (
              <li>
                <span class="markup-note-number" aria-hidden="true">
                  {index + 1}
                </span>
                <textarea
                  ref={(element) =>
                    createEffect(() => {
                      if (props.focusIndex !== index) return;
                      element.focus();
                      props.onFocused();
                    })
                  }
                  class="input-field"
                  aria-label={`Comment ${index + 1}`}
                  placeholder="Type a comment"
                  rows={2}
                  value={note().text}
                  onInput={(event) => props.onText(note(), event.currentTarget.value)}
                  // A comment left blank says nothing; dropping it keeps the numbers
                  // here the same as the ones the agent gets. Switching windows is
                  // not leaving it, so the marker waits for its words.
                  onBlur={() =>
                    document.hasFocus() && !note().text.trim() && props.onRemove(note())
                  }
                  onKeyDown={(event) => {
                    if (event.isComposing) return;
                    // Done with this comment; Escape must not also leave markup or close.
                    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Escape') {
                      event.preventDefault();
                      props.onDone();
                    }
                  }}
                />
                <button
                  type="button"
                  class="markup-note-remove"
                  aria-label={`Remove comment ${index + 1}`}
                  title="Remove comment"
                  onClick={() => props.onRemove(note())}
                >
                  <CloseIcon size={14} />
                </button>
              </li>
            )}
          </Index>
        </ol>
      </Show>
      <div class="markup-notes-footer">
        <p
          class="markup-error"
          classList={{ 'markup-delivered': !props.error && !!props.status }}
          role={props.error ? 'alert' : 'status'}
          tabIndex={props.error ? 0 : undefined}
        >
          {props.error || props.status}
        </p>
        <div class="markup-notes-actions">{props.actions}</div>
      </div>
    </aside>
  );
}
