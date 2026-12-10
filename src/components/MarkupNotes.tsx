import { Index, Show, createEffect, type JSX } from 'solid-js';
import type { NoteShape } from '../lib/image-markup';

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
  actions: JSX.Element;
}) {
  return (
    <aside class="markup-notes" aria-label="Comments">
      <Show
        when={props.notes.length}
        fallback={<p class="markup-notes-hint">Click a spot or drag an area to comment on it.</p>}
      >
        <ol>
          <Index each={props.notes}>
            {(note, index) => (
              <li>
                <span class="markup-note-number" aria-hidden="true">
                  {index + 1}
                </span>
                <input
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
                    if (event.key === 'Enter' || event.key === 'Escape') {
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
                  ×
                </button>
              </li>
            )}
          </Index>
        </ol>
      </Show>
      <div class="markup-notes-footer">
        <p class="markup-error" role="alert" title={props.error}>
          {props.error}
        </p>
        <div class="dialog-footer markup-notes-actions">{props.actions}</div>
      </div>
    </aside>
  );
}
