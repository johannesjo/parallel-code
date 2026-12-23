import { Match, Show, Switch, createUniqueId } from 'solid-js';
import { SLOT_LIMITS, type SlotDefinition } from '../../../lib/card-slots';
import { layoutEditable, type CardDraft } from './card-draft';
import { CardCheckbox } from './CardCheckbox';
import { SLOT_TYPE_NAMES, SlotTypeGlyph, SlotTypePicker } from './SlotTypePicker';

const numberOf = (value: string) => (value.trim() === '' ? undefined : Number(value));

/** The settings only some types have. */
function TypeSettings(props: {
  slot: SlotDefinition;
  builtIn: boolean;
  set: (patch: Partial<SlotDefinition>) => void;
}) {
  return (
    <Switch>
      <Match when={props.slot.type === 'score' || props.slot.type === 'scores'}>
        <label class="card-editor-number">
          Warn below
          <input
            class="input-field"
            type="number"
            // Confidence's merge bar never goes under 60, so neither does its warning.
            min={props.builtIn ? '60' : '0'}
            max="100"
            value={props.slot.warnBelow ?? ''}
            onInput={(e) => props.set({ warnBelow: numberOf(e.currentTarget.value) })}
          />
        </label>
      </Match>
      <Match when={props.slot.type === 'stat'}>
        <label class="card-editor-number">
          Warn above
          <input
            class="input-field"
            type="number"
            min="0"
            value={props.slot.limit ?? ''}
            onInput={(e) => props.set({ limit: numberOf(e.currentTarget.value) })}
          />
        </label>
      </Match>
      {/* A rating replaces the last one, so Confidence's lists never add up. */}
      <Match when={props.slot.type === 'items' && !props.builtIn}>
        <CardCheckbox
          checked={!!props.slot.addUp}
          onChange={(on) => props.set({ addUp: on || undefined })}
        >
          Keep items from earlier turns
        </CardCheckbox>
      </Match>
    </Switch>
  );
}

/** The settings of the slot picked on the card. */
export function SlotFields(props: {
  card: CardDraft;
  slot: SlotDefinition;
  /** The label field, which takes the keyboard when a slot is added or opened from the card. */
  labelRef: (el: HTMLInputElement) => void;
}) {
  const typeLabel = createUniqueId();
  const editable = () => layoutEditable(props.card.draft);
  const set = (patch: Partial<SlotDefinition>) => props.card.setSlot(props.slot.id, patch);
  /** Who reads the slot's instruction; a check or the app reads none. */
  const reader = () => {
    const { kind } = props.card.draft.source;
    return kind === 'model' || kind === 'agent' ? kind : undefined;
  };
  return (
    <>
      <label class="card-editor-field card-editor-stack">
        <span class="card-editor-label">Label</span>
        <input
          ref={props.labelRef}
          class="input-field"
          maxLength={SLOT_LIMITS.label}
          value={props.slot.label}
          onInput={(e) => set({ label: e.currentTarget.value })}
        />
      </label>
      <div class="card-editor-field card-editor-stack">
        <span class="card-editor-label" id={typeLabel}>
          Shows as
        </span>
        <Show
          when={editable()}
          fallback={
            <span class="card-editor-fixed-type">
              <SlotTypeGlyph type={props.slot.type} />
              {SLOT_TYPE_NAMES[props.slot.type]}, set by what fills the card
            </span>
          }
        >
          <SlotTypePicker
            type={props.slot.type}
            labelledBy={typeLabel}
            onPick={(type) => props.card.setSlotType(props.slot.id, type)}
          />
        </Show>
      </div>
      <Show when={reader()}>
        {(who) => (
          <label class="card-editor-field card-editor-stack">
            <span class="card-editor-label">Instruction for the {who()}</span>
            <textarea
              class="input-field"
              rows={3}
              maxLength={SLOT_LIMITS.hint}
              placeholder="Optional: what belongs in this slot, and what doesn't"
              value={props.slot.hint ?? ''}
              // Saved as one line; the field only wraps it.
              onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && e.preventDefault()}
              onInput={(e) => set({ hint: e.currentTarget.value || undefined })}
            />
          </label>
        )}
      </Show>
      <div class="card-editor-options">
        {/* A hidden slot still fills and can be pinned; Confidence keeps its findings this way. */}
        <Show when={editable()}>
          <CardCheckbox
            checked={!props.slot.hidden}
            onChange={(on) => set({ hidden: on ? undefined : true })}
          >
            Show in the card
          </CardCheckbox>
        </Show>
        <CardCheckbox
          checked={props.card.draft.pinned?.includes(props.slot.id) ?? false}
          onChange={(on) => props.card.setPinned(props.slot.id, on)}
        >
          Show below the task title
        </CardCheckbox>
        {/* Last, so a change of type moves nothing above it. */}
        <Show when={editable()}>
          <TypeSettings slot={props.slot} builtIn={!!props.card.draft.builtIn} set={set} />
        </Show>
      </div>
    </>
  );
}
