import { For, Show, createSignal, type JSX } from 'solid-js';
import {
  pinGroups,
  showsCardName,
  showsInPinRow,
  showsSlotLabel,
  shownSlots,
  slotSummary,
} from '../../../lib/card-display';
import { SLOT_LIMITS, type SlotDefinition } from '../../../lib/card-slots';
import type { CardDefinition, CardValues } from '../../../lib/cards';
import { projectCheck } from '../../../store/store';
import { CardSlot } from '../../cards/CardSlot';
import { CardMetaText } from '../../cards/CardView';
import { PinGroups } from '../../cards/PinRow';
import { PlusSmallIcon } from '../../icons';
import '../../cards/cards.css';
import { layoutEditable, type CardDraft } from './card-draft';
import { SAMPLE, createStageValues } from './card-values';
import { createListDrag, type ListDrag } from './list-drag';
import { SLOT_TYPE_NAMES } from './SlotTypePicker';

/** A slot as the stage draws it, found again after a move gave it a new place or element. */
export const slotOption = (within: Element | undefined, slotId: string) =>
  [...(within?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
    (option) => option.dataset.slot === slotId,
  );

const KEY_STEPS: Partial<Record<string, 1 | -1>> = { ArrowDown: 1, ArrowUp: -1 };

/** The command a check card would run: a project's own, or the check's id when no project has it yet. */
function checkCommand(card: CardDefinition): string | undefined {
  const source = card.source;
  if (source.kind !== 'check') return undefined;
  return projectCheck(source.checkId)?.command ?? source.checkId;
}

/** The row a task shows under a check card or an AI card filled on demand, as `CheckCardActions` and `ModelCardActions` draw it. */
function DrawnActions(props: { card: CardDefinition }) {
  const command = () => checkCommand(props.card);
  const manual = () => props.card.source.kind === 'model' && props.card.source.trigger === 'manual';
  return (
    <Show when={command() !== undefined || manual()}>
      <div class="card-check">
        <Show when={command()}>{(text) => <code>{text()}</code>}</Show>
        <button type="button" class="btn-secondary cards-btn card-check-run" inert>
          {command() === undefined ? 'Refresh' : 'Run again'}
        </button>
      </div>
    </Show>
  );
}

/** One slot to pick: drawn as the card shows it, or named in the list of those it leaves out. */
function SlotOption(props: {
  class: string;
  slot: SlotDefinition;
  /** Its place in the layout, which a drop on it hands over. */
  index: number;
  /** What it says, for a screen reader; the drawing itself is inert. */
  says: string;
  sample?: boolean;
  selected: boolean;
  /** The one slot Tab goes to; arrow keys reach the rest. */
  tabStop: boolean;
  drag: ListDrag;
  draggable: boolean;
  onSelect: () => void;
  /** Selects it by a click, which looks for its settings next. */
  onPick: () => void;
  onOpen: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  children: JSX.Element;
}) {
  return (
    <div
      class={props.class}
      role="option"
      aria-label={props.says}
      aria-selected={props.selected}
      tabIndex={props.tabStop ? 0 : -1}
      data-slot={props.slot.id}
      data-type={props.slot.type}
      data-sample={props.sample ? '' : undefined}
      data-dragging={props.drag.id() === props.slot.id ? '' : undefined}
      data-drop={props.drag.side(props.index)}
      title={props.sample ? 'No value from this task yet, so a sample is shown' : undefined}
      draggable={props.draggable}
      onClick={(e) => {
        // The card around it picks itself.
        e.stopPropagation();
        props.onPick();
      }}
      onDblClick={() => props.onOpen()}
      onKeyDown={(e) => props.onKeyDown(e)}
      onDragStart={(e) => {
        props.onSelect();
        props.drag.start(e, props.slot.id);
      }}
      onDragEnd={() => props.drag.end()}
      onDragOver={(e) => {
        // Only a slot of this card: a file dragged over the editor is not ours to accept.
        if (!props.drag.id()) return;
        e.preventDefault();
        props.drag.over(props.index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        props.drag.drop(props.index);
      }}
    >
      {props.children}
    </div>
  );
}

/**
 * The card as a task shows it, and the form at once: a click on a slot opens
 * its settings, and dragging it or Alt with an arrow key moves it. Drawn with
 * the task's own slot and pin components, so it can't drift from them.
 */
export function CardStage(props: {
  card: CardDraft;
  /** A drafted layout, drawn in the card's place until it is used or left. */
  proposal: CardDefinition | undefined;
  /** Id of the slot whose settings are open. */
  selected: string | undefined;
  /** Opens a slot's settings, or the card's own without one. */
  onSelect: (slotId: string | undefined) => void;
  /** As `onSelect`, by a click on the slot. */
  onPick: (slotId: string) => void;
  /** Goes on to a slot's label, to type in it. */
  onOpen: (slotId: string) => void;
  onAdd: () => void;
  /** Removes a slot and selects the one next to it. */
  onRemove: (slotId: string) => void;
}) {
  // The draft is one store for as long as the editor is open.
  // eslint-disable-next-line solid/reactivity
  const { draft, indexOf, canStep, stepSlot, dropSlot, showSlot } = props.card;
  const values = createStageValues(draft.id, () => !!props.proposal);
  const [canvas, setCanvas] = createSignal<HTMLDivElement>();
  const editable = () => layoutEditable(draft);
  const full = () => draft.slots.length >= SLOT_LIMITS.slots;
  const shown = () => shownSlots(draft);
  const left = () => draft.slots.filter((slot) => slot.hidden);
  /** In the order they are drawn: the card's slots, then those it leaves out. */
  const order = () => [...shown(), ...left()].map((slot) => slot.id);
  const tabStop = () => props.selected ?? order()[0];

  const focusSlot = (slotId: string) => slotOption(canvas(), slotId)?.focus();
  const drag = createListDrag({
    indexOf,
    onDrop: (slotId, index) => {
      dropSlot(slotId, index);
      focusSlot(slotId);
    },
  });
  /** With every slot left out there is none to drop one on, so the empty card takes it. */
  function dropOnEmptyCard(event: DragEvent) {
    event.preventDefault();
    const held = drag.id();
    drag.end();
    if (held === undefined) return;
    showSlot(held);
    focusSlot(held);
  }

  function onSlotKey(event: KeyboardEvent, slotId: string) {
    const by = KEY_STEPS[event.key];
    if (by && event.altKey) {
      if (!editable() || !canStep(slotId, by)) return;
      stepSlot(slotId, by);
      // Its element moved, which drops focus.
      focusSlot(slotId);
    } else if (by) {
      const next = order()[order().indexOf(slotId) + by];
      if (next) {
        props.onSelect(next);
        focusSlot(next);
      }
    } else if (event.key === 'Enter' || event.key === ' ') props.onOpen(slotId);
    else if ((event.key === 'Delete' || event.key === 'Backspace') && editable()) {
      // One slot a press: held down, it would go on to empty the card.
      if (!event.repeat) {
        props.onRemove(slotId);
        if (props.selected) focusSlot(props.selected);
      }
    } else return;
    event.preventDefault();
  }

  /** What a slot says, for a screen reader: its drawing is inert. */
  const says = (slot: SlotDefinition) => {
    const parts = `${slot.label}, ${SLOT_TYPE_NAMES[slot.type]}`;
    if (slot.hidden) return `${parts}, not shown in the card`;
    if (values.isSample(slot)) return `${parts}: no value yet`;
    return `${parts}: ${slotSummary(slot, values.value(slot))}`;
  };
  const option = (slot: SlotDefinition) => ({
    slot,
    get index() {
      return indexOf(slot.id);
    },
    get says() {
      return says(slot);
    },
    get selected() {
      return props.selected === slot.id;
    },
    get tabStop() {
      return tabStop() === slot.id;
    },
    get draggable() {
      return editable();
    },
    drag,
    onSelect: () => props.onSelect(slot.id),
    onPick: () => props.onPick(slot.id),
    onOpen: () => props.onOpen(slot.id),
    onKeyDown: (event: KeyboardEvent) => onSlotKey(event, slot.id),
  });

  /** The card as drawn: the draft, or the layout proposed for it. */
  const drawn = (): CardDefinition =>
    props.proposal
      ? { ...draft, source: props.proposal.source, slots: props.proposal.slots }
      : draft;
  const pins = () => {
    const card = drawn();
    const state: CardValues = {
      // A slot this task has no value for shows a dash there, as it does on the task.
      values: Object.fromEntries(
        card.slots
          .filter((slot) => !values.isSample(slot))
          .map((slot) => [slot.id, values.value(slot)]),
      ),
      at: 0,
    };
    return pinGroups([card], { cards: { [card.id]: state } });
  };
  const confidence = () => draft.builtIn === 'confidence';
  // As CardView names it: Confidence goes unnamed too, since its scores say what it is.
  const named = () => !confidence() && showsCardName(drawn());

  return (
    <section class="card-editor-stage" aria-label="Card">
      <header class="card-editor-head">
        <h3>{props.proposal ? 'New layout' : 'Card'}</h3>
        <Show
          when={!props.proposal && values.tasks.length}
          fallback={<span class="card-editor-from">sample values</span>}
        >
          <label class="card-editor-from">
            <span>Values from</span>
            <select
              class="input-field"
              value={values.taskId()}
              onChange={(e) => values.setTaskId(e.currentTarget.value)}
            >
              <For each={values.tasks}>
                {(task) => <option value={task.taskId}>{task.name}</option>}
              </For>
              <option value={SAMPLE}>sample values</option>
            </select>
          </label>
        </Show>
      </header>
      <div
        ref={setCanvas}
        class="card-editor-canvas"
        onDragLeave={(e) => {
          // Out of the card, a drop lands nowhere, so no slot stays marked.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag.over(undefined);
        }}
      >
        <div class="card-editor-card">
          <div
            class="card"
            classList={{
              'card-confidence': confidence(),
              'card-unnamed': !named() && !confidence(),
            }}
            data-card-id={draft.id}
            onClick={() => !props.proposal && props.onSelect(undefined)}
          >
            <div class="card-head">
              <Show when={named()}>
                <span class="card-name">{draft.name.trim() || 'Untitled card'}</span>
              </Show>
              <span class="card-meta">
                {/* App cards show only the age in a task, as CardView does. */}
                <CardMetaText
                  source={drawn().source.kind === 'app' ? undefined : values.source(drawn())}
                  state={values.age()}
                />
              </span>
            </div>
            <Show
              when={!props.proposal}
              fallback={
                <div class="card-body" role="list" aria-label="Slots of the new layout">
                  <For each={shownSlots(drawn())}>
                    {(slot) => (
                      <div
                        class="card-editor-proposed"
                        role="listitem"
                        aria-label={says(slot)}
                        data-type={slot.type}
                      >
                        <div inert>
                          <CardSlot
                            slot={slot}
                            value={values.value(slot)}
                            showLabel={showsSlotLabel(drawn(), slot)}
                          />
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              }
            >
              <div class="card-body" role="listbox" aria-label="Slots in the card">
                <For
                  each={shown()}
                  fallback={
                    <p
                      class="card-empty"
                      onDragOver={(e) => drag.id() && e.preventDefault()}
                      onDrop={dropOnEmptyCard}
                    >
                      No slot is shown in the card. Drag one here to show it.
                    </p>
                  }
                >
                  {(slot) => (
                    <SlotOption
                      class="card-editor-slot"
                      {...option(slot)}
                      sample={values.isSample(slot)}
                    >
                      <div inert>
                        <CardSlot
                          slot={slot}
                          value={values.value(slot)}
                          showLabel={showsSlotLabel(draft, slot)}
                        />
                      </div>
                    </SlotOption>
                  )}
                </For>
              </div>
            </Show>
            <DrawnActions card={drawn()} />
          </div>
        </div>
        <Show when={!props.proposal}>
          <Show when={editable()}>
            <button
              type="button"
              class="card-editor-quiet card-editor-add"
              disabled={full()}
              title={full() ? `${SLOT_LIMITS.slots} slots at most` : undefined}
              onClick={() => props.onAdd()}
            >
              <PlusSmallIcon size={12} /> Add slot
            </button>
          </Show>
          <Show when={left().length}>
            <div class="card-editor-left-out">
              <span class="card-editor-label">Filled, but not shown in the card</span>
              <div role="listbox" aria-label="Slots not shown in the card">
                <For each={left()}>
                  {(slot) => (
                    <SlotOption class="card-editor-left-slot" {...option(slot)}>
                      <span>{slot.label}</span>
                      <span class="card-editor-left-type">{SLOT_TYPE_NAMES[slot.type]}</span>
                    </SlotOption>
                  )}
                </For>
              </div>
            </div>
          </Show>
        </Show>
      </div>
      <div class="card-editor-bar">
        <span class="card-editor-label">Below the task title</span>
        <div class="card-editor-surface">
          <Show
            when={showsInPinRow(drawn())}
            fallback={<div class="pin-row">Nothing from this card yet</div>}
          >
            <PinGroups groups={pins()} label="Below the task title" />
          </Show>
        </div>
      </div>
    </section>
  );
}
