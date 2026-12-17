import { createSignal, createUniqueId } from 'solid-js';
import { ConfirmDialog } from '../ConfirmDialog';
import type { UnderstandingTourController } from '../../lib/create-understanding-tour';
import { MAX_QUESTION_CHARS } from '../../lib/understanding-prompt';
import { UnderstandButton } from './UnderstandButton';
import { askCodeModelLabel } from './ask-code-label';

/**
 * Tours an area of the code from the reader's question, such as "How does
 * sync work?". The button shows the state of the latest question's tour, and
 * pressing it asks first, prefilled with that question: unchanged, its ready
 * tour opens; edited, a new tour starts. A running tour is cancelled instead.
 */
export function AreaTourButton(props: {
  tour: UnderstandingTourController;
  /** The latest question asked here, or empty before the first. */
  question: string;
  onAsk: (question: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const inputId = createUniqueId();
  const asked = () => draft().trim();
  let input: HTMLInputElement | undefined;
  const submit = () => {
    if (!asked()) return;
    setOpen(false);
    props.onAsk(asked());
  };
  const ask = () => {
    setDraft(props.question);
    setOpen(true);
    // After the dialog takes focus from the button, so the field keeps it.
    requestAnimationFrame(() => input?.select());
  };

  return (
    <>
      <UnderstandButton
        label="Tour an Area"
        tour={props.tour}
        kind="area"
        subject={props.question}
        onClick={ask}
      />
      <ConfirmDialog
        open={open()}
        title="Tour an area of the code"
        describedBy={`${inputId}-help`}
        message={
          <>
            <p id={`${inputId}-help`} style={{ margin: '0 0 12px' }}>
              Ask how part of the code works. {askCodeModelLabel()} reads this task's code and
              answers with a short tour: the parts, one real case end to end, and what not to break.
              It runs in the background and takes a few minutes.
            </p>
            <label for={inputId} class="dialog-sr-only">
              Your question
            </label>
            <input
              ref={input}
              id={inputId}
              class="input-field"
              type="text"
              maxLength={MAX_QUESTION_CHARS}
              placeholder="How does sync handle conflicts?"
              value={draft()}
              onInput={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.isComposing) return;
                event.preventDefault();
                submit();
              }}
              style={{ width: '100%', 'box-sizing': 'border-box' }}
            />
          </>
        }
        confirmLabel={props.tour.isReady('area', asked()) ? 'Open Tour' : 'Start Tour'}
        confirmDisabled={!asked()}
        autoFocusCancel={false}
        onConfirm={submit}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
