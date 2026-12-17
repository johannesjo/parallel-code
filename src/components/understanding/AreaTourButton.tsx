import { Show, createSignal, createUniqueId } from 'solid-js';
import { ConfirmDialog } from '../ConfirmDialog';
import { projectInputStyle } from '../ProjectDialogParts';
import type { UnderstandingTourController } from '../../lib/create-understanding-tour';
import { MAX_QUESTION_CHARS } from '../../lib/understanding-prompt';
import { canReadTaskCode } from '../../lib/change-tour-request';
import { store } from '../../store/core';
import { UnderstandButton } from './UnderstandButton';
import { askCodeModelLabel } from './ask-code-label';

/** Why the chosen tour model cannot read this task's code; empty when it can. */
function unreadableReason(dockerMode: boolean | undefined): string {
  if (canReadTaskCode(store.askCodeProvider, dockerMode)) return '';
  if (store.askCodeProvider === 'codex')
    return "Codex does not read a Docker task's files: pick Claude Code under Settings › AI assist.";
  return 'Touring an area needs Claude Code or Codex to read the code: pick one under Settings › AI assist.';
}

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
  /** A Docker task's files are out of Codex's reach. */
  dockerMode?: boolean;
  onAsk: (question: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const inputId = createUniqueId();
  const asked = () => draft().trim();
  const ready = () => props.tour.isReady('area', asked());
  const unreadable = () => unreadableReason(props.dockerMode);
  // A ready tour opens without reading anything; only a new one needs the code.
  const blocked = () => !asked() || (!ready() && unreadable() !== '');
  let input: HTMLInputElement | undefined;
  const submit = () => {
    if (blocked()) return;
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
              <Show when={unreadable()}> {unreadable()}</Show>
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
              style={{ ...projectInputStyle, width: '100%', 'box-sizing': 'border-box' }}
            />
          </>
        }
        confirmLabel={ready() ? 'Open Tour' : 'Start Tour'}
        confirmDisabled={blocked()}
        autoFocusCancel={false}
        onConfirm={submit}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
