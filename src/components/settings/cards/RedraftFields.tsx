import { Show } from 'solid-js';
import { CARD_LIMITS, type CardDefinition, type CardSource } from '../../../lib/cards';
import { sourceLabel, triggerLabel } from '../../../lib/card-display';
import { projectCheck, store } from '../../../store/store';

/** What the new layout brings besides its slots, which the card shows. */
function filledBy(source: CardSource): string {
  switch (source.kind) {
    case 'model':
      return `${sourceLabel(source, store.briefModel)} fills it ${triggerLabel(source)}, with a new prompt.`;
    case 'agent':
      return "The task's agent fills it, and is told the text above.";
    case 'check':
      return `The check “${projectCheck(source.checkId)?.name ?? source.checkId}” fills it.`;
    case 'app':
      return 'The app fills it from facts it has.';
  }
}

/** Describe the card again: the answer is drawn on the card, to use or to leave. */
export function RedraftFields(props: {
  description: string;
  onDescription: (text: string) => void;
  /** The description field, which has the keyboard here first. */
  fieldRef: (el: HTMLTextAreaElement) => void;
  busy: boolean;
  onDraft: () => void;
  /** The drafted card, once there is one. */
  proposal: CardDefinition | undefined;
  /** Labels of the saved slots the new layout no longer has. */
  lost: string[];
  onUse: (layout: CardDefinition) => void;
  onKeep: () => void;
}) {
  const action = () => {
    if (props.busy) return 'Drafting…';
    return props.proposal ? 'Draft again' : 'Draft new layout';
  };
  return (
    <>
      <label class="card-editor-field card-editor-stack">
        <span class="card-editor-label">Describe the card you want</span>
        <textarea
          ref={props.fieldRef}
          class="input-field"
          rows={5}
          maxLength={CARD_LIMITS.description}
          value={props.description}
          onInput={(e) => props.onDescription(e.currentTarget.value)}
        />
      </label>
      <p class="card-editor-hint">
        One call to the default AI model, with this text and the names of your checks; no task
        content is sent. Your card stays as it is until you use the new layout.
      </p>
      <div class="card-editor-actions">
        <button
          type="button"
          class="btn-secondary card-editor-button"
          disabled={!props.description.trim()}
          // Not disabled while it works: that would drop the keyboard out of the dialog.
          aria-disabled={props.busy}
          onClick={() => !props.busy && props.onDraft()}
        >
          {action()}
        </button>
      </div>
      {/* Always there: a status that arrives together with its text goes unread. */}
      <div role="status">
        <Show when={props.proposal}>
          {(next) => (
            <p class="card-editor-proposal">
              The card shows the new layout. {filledBy(next().source)}
              <Show when={props.lost.length}>
                {' '}
                Using it clears the stored values of {props.lost.join(', ')}.
              </Show>
            </p>
          )}
        </Show>
      </div>
      <Show when={props.proposal}>
        {(next) => (
          <div class="card-editor-actions">
            <button
              type="button"
              class="btn-primary card-editor-button"
              onClick={() => props.onUse(next())}
            >
              Use new layout
            </button>
            <button
              type="button"
              class="btn-secondary card-editor-button"
              onClick={() => props.onKeep()}
            >
              Keep mine
            </button>
          </div>
        )}
      </Show>
    </>
  );
}
