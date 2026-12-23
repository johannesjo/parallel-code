import {
  Match,
  Show,
  Switch,
  batch,
  createMemo,
  createSignal,
  onCleanup,
  type JSX,
} from 'solid-js';
import { CARD_LIMITS, type CardDefinition } from '../../../lib/cards';
import { holdsMergeEvidence } from '../../../lib/confidence-card';
import { errMessage } from '../../../lib/log';
import { alt } from '../../../lib/platform';
import { addCard, draftCard, saveCard, store } from '../../../store/store';
import { Dialog } from '../../Dialog';
import { DialogFooter } from '../../DialogFooter';
import { ArrowDownIcon, ArrowUpIcon, ChevronLeftIcon, SparkleIcon, TrashIcon } from '../../icons';
import { createCardDraft, layoutEditable, type CardDraft } from './card-draft';
import { CardPlacesFields } from './CardPlacesFields';
import { CardSourceFields } from './CardSourceFields';
import { CardStage } from './CardStage';
import { RedraftFields } from './RedraftFields';
import { SlotFields } from './SlotFields';
import './card-editor.css';

/** What the panel beside the card holds. */
type Panel = { kind: 'card' } | { kind: 'redraft' } | { kind: 'slot'; id: string };
const CARD_PANEL: Panel = { kind: 'card' };

/** Back to the card's own settings, from a slot or the redraft. */
function BackButton(props: { onClick: () => void }) {
  return (
    <button
      type="button"
      class="card-editor-quiet card-editor-back"
      onClick={() => props.onClick()}
    >
      <ChevronLeftIcon size={12} /> Card settings
    </button>
  );
}

function ToolButton(props: {
  label: string;
  title: string;
  disabled: boolean;
  onClick: () => void;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.title}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  );
}

/** Moves and removes the picked slot without a drag. */
function SlotTools(props: { card: CardDraft; slotId: string; onRemove: () => void }) {
  const last = () => props.card.draft.slots.length === 1;
  return (
    <span class="card-editor-tools">
      <ToolButton
        label="Move up"
        title={`Move up (${alt}+↑)`}
        disabled={!props.card.canStep(props.slotId, -1)}
        onClick={() => props.card.stepSlot(props.slotId, -1)}
      >
        <ArrowUpIcon size={12} />
      </ToolButton>
      <ToolButton
        label="Move down"
        title={`Move down (${alt}+↓)`}
        disabled={!props.card.canStep(props.slotId, 1)}
        onClick={() => props.card.stepSlot(props.slotId, 1)}
      >
        <ArrowDownIcon size={12} />
      </ToolButton>
      <ToolButton
        label="Remove slot"
        title={last() ? 'A card needs one slot' : 'Remove slot (Delete)'}
        disabled={last()}
        onClick={() => props.onRemove()}
      >
        <TrashIcon size={12} />
      </ToolButton>
    </span>
  );
}

/** Why a Confidence layout without the score list or the findings never lets a task merge. */
function MergeNote(props: { draft: CardDefinition; onRestore: () => void }) {
  return (
    <Show when={props.draft.builtIn === 'confidence' && !holdsMergeEvidence(props.draft)}>
      <span class="card-editor-merge-note" role="note">
        Without the default score list and findings, no task shows as ready to merge.
        <button type="button" class="card-editor-quiet" onClick={() => props.onRestore()}>
          Add them back
        </button>
      </span>
    </Show>
  );
}

interface CardEditorProps {
  card: CardDefinition;
  isNew: boolean;
  onClose: () => void;
  /** Asks to remove the saved card; left out for a card that was never added. */
  onRemove?: () => void;
}

/**
 * Edits one card, new or saved: the card itself on one side, and on the other
 * the settings of what is picked on it. Nothing reaches the store until Save
 * or Add card.
 */
export function CardEditor(props: CardEditorProps) {
  // A copy taken when the editor opens; the store's card stays untouched until Save.
  // eslint-disable-next-line solid/reactivity
  const card = createCardDraft(props.card);
  const { draft } = card;
  const [panel, setPanel] = createSignal<Panel>(CARD_PANEL);
  const [error, setError] = createSignal('');
  const slot = createMemo(() => {
    const open = panel();
    return open.kind === 'slot' ? draft.slots.find((entry) => entry.id === open.id) : undefined;
  });
  let label: HTMLInputElement | undefined;
  let layout: HTMLDivElement | undefined;

  const [description, setDescription] = createSignal('');
  const [proposal, setProposal] = createSignal<CardDefinition>();
  const [drafting, setDrafting] = createSignal(false);
  // The request being waited for; an answer to one the user walked away from is dropped.
  // The call itself runs to its end: draftCard has no way to cancel it.
  let request = 0;
  onCleanup(() => request++);

  /** Opens a slot's settings, or the card's own; leaves a redraft that was open. */
  function selectSlot(slotId: string | undefined) {
    request++;
    batch(() => {
      setDrafting(false);
      setProposal(undefined);
      setError('');
      setPanel(slotId === undefined ? CARD_PANEL : { kind: 'slot', id: slotId });
    });
  }
  function openSlot(slotId: string) {
    selectSlot(slotId);
    label?.focus();
    label?.select();
  }
  /** Back to the card's settings, with the keyboard on the slot it was in: its fields are gone. */
  function leavePanel() {
    const from = slot()?.id;
    selectSlot(undefined);
    [...(layout?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
      .find((option) => option.dataset.slot === from)
      ?.focus();
  }
  /** Escape takes one step back first: closing the editor from a slot would throw its changes away. */
  function onEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing || panel().kind === 'card') return;
    event.preventDefault();
    leavePanel();
  }
  /** One step, so the panel goes from slot to slot without passing through the card's settings. */
  const removeSlot = (slotId: string) => batch(() => selectSlot(card.removeSlot(slotId)));

  function openRedraft() {
    setDescription(draft.description);
    setPanel({ kind: 'redraft' });
  }

  async function redraft() {
    const mine = ++request;
    setDrafting(true);
    setError('');
    try {
      const next = await draftCard(description());
      if (mine === request) setProposal(next);
    } catch (failure) {
      if (mine === request) setError(errMessage(failure));
    } finally {
      if (mine === request) setDrafting(false);
    }
  }

  function applyLayout(next: CardDefinition) {
    card.applyLayout(next);
    selectSlot(undefined);
  }

  /** Labels of the slots that hold values on tasks and that the new layout leaves out. */
  const lost = () => {
    const kept = new Set(proposal()?.slots.map((entry) => entry.id));
    const saved = new Set(props.isNew ? [] : props.card.slots.map((entry) => entry.id));
    return draft.slots
      .filter((entry) => saved.has(entry.id) && !kept.has(entry.id))
      .map((entry) => entry.label);
  };

  function restoreMergeSlots() {
    setError(card.restoreMergeSlots() ? '' : 'Remove a slot first to make room for them.');
  }

  function save() {
    const saved = card.tidied();
    // Restore drops a card without slots or with a check source naming no check.
    if (!saved) return setError('A card needs a source and at least one slot.');
    if (!props.isNew) saveCard(saved);
    else if (!addCard(saved))
      return setError(
        store.cardDefinitions.length >= CARD_LIMITS.cards
          ? `${CARD_LIMITS.cards} cards at most; remove one first.`
          : 'A card with this id was added meanwhile; pick the entry again.',
      );
    props.onClose();
  }

  return (
    <Dialog
      open
      onClose={props.onClose}
      // Wide enough for the card beside its settings; narrow windows stack them.
      width="min(1040px, calc(100vw - 48px))"
      labelledBy="card-editor-title"
      closeOnBackdrop={false}
    >
      <h2 id="card-editor-title" class="card-editor-title">
        {props.isNew ? 'Add card' : `Edit ${props.card.name}`}
      </h2>
      <div ref={layout} class="card-editor-layout" onKeyDown={onEscape}>
        {/* First: the card is what the settings are about, so it is read first and stays on top when stacked. */}
        <CardStage
          card={card}
          proposal={proposal()}
          selected={slot()?.id}
          onSelect={selectSlot}
          onOpen={openSlot}
          onAdd={() => openSlot(card.addSlot())}
          onRemove={removeSlot}
        />
        <section class="card-editor-panel" aria-label={slot() ? 'Slot settings' : 'Card settings'}>
          <Switch>
            <Match when={slot()}>
              {(open) => (
                <>
                  <header class="card-editor-head">
                    <BackButton onClick={leavePanel} />
                    <Show when={layoutEditable(draft)}>
                      <SlotTools
                        card={card}
                        slotId={open().id}
                        onRemove={() => removeSlot(open().id)}
                      />
                    </Show>
                  </header>
                  <div class="card-editor-body">
                    <SlotFields card={card} slot={open()} labelRef={(el) => (label = el)} />
                  </div>
                </>
              )}
            </Match>
            <Match when={panel().kind === 'redraft'}>
              <header class="card-editor-head">
                <BackButton onClick={leavePanel} />
              </header>
              <div class="card-editor-body">
                <RedraftFields
                  description={description()}
                  onDescription={setDescription}
                  busy={drafting()}
                  onDraft={() => void redraft()}
                  proposal={proposal()}
                  lost={lost()}
                  onUse={applyLayout}
                  onKeep={() => setProposal(undefined)}
                />
              </div>
            </Match>
            <Match when={true}>
              <header class="card-editor-head">
                <h3>Card settings</h3>
                {/* Confidence is laid out by its rating and an app card by its fact. */}
                <Show when={!draft.builtIn && draft.source.kind !== 'app'}>
                  <button
                    type="button"
                    class="card-editor-quiet"
                    title="Describe the card and let the default AI model lay it out"
                    onClick={openRedraft}
                  >
                    <SparkleIcon size={12} /> Redraft…
                  </button>
                </Show>
              </header>
              <div class="card-editor-body">
                <label class="card-editor-field">
                  <span class="card-editor-label">Name</span>
                  <input
                    class="input-field"
                    maxLength={CARD_LIMITS.name}
                    value={draft.name}
                    onInput={(e) => card.setName(e.currentTarget.value)}
                  />
                </label>
                <CardSourceFields card={card} />
                <hr class="card-editor-rule" />
                <CardPlacesFields card={card} />
              </div>
            </Match>
          </Switch>
        </section>
      </div>
      <DialogFooter
        error={error()}
        note={
          // Beside the buttons, where it coming and going moves nothing.
          <Show
            when={proposal()}
            fallback={<MergeNote draft={draft} onRestore={restoreMergeSlots} />}
          >
            Use the new layout or keep yours first.
          </Show>
        }
        start={
          <Show when={props.onRemove}>
            {(remove) => (
              // Neutral until confirmed: the question it opens carries the warning.
              <button type="button" class="btn-secondary" onClick={() => remove()()}>
                Remove card
              </button>
            )}
          </Show>
        }
      >
        <button type="button" class="btn-secondary" onClick={() => props.onClose()}>
          Cancel
        </button>
        <button
          type="button"
          class="btn-primary"
          // The card shown is not the one Save would keep.
          disabled={!!proposal()}
          onClick={save}
        >
          {props.isNew ? 'Add card' : 'Save'}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
