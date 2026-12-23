/**
 * The card being edited: a copy taken when the editor opens, and every change
 * the editor makes to it. Nothing here reaches the store; the editor saves
 * what `tidied` returns.
 */

import { createStore, produce, unwrap } from 'solid-js/store';
import { SLOT_LIMITS, type SlotDefinition, type SlotType } from '../../../lib/card-slots';
import {
  defaultConfidenceSlots,
  freeCardId,
  persistCardDefinitions,
  restoreCardDefinitions,
  withProjectSetting,
  type CardDefinition,
  type CardSource,
} from '../../../lib/cards';
import { checkCard } from '../../../lib/check-card';

export type ModelSource = Extract<CardSource, { kind: 'model' }>;
export type CheckSource = Extract<CardSource, { kind: 'check' }>;

/** Settings that are either on or left out, as cards are saved. */
type CardSwitch = 'mini' | 'showAtFinish' | 'hideEmpty';

/** The slots the merge check reads a rating from. */
const MERGE_SLOTS = new Set(['scores', 'findings']);

/** Confidence, model, agent and JSON check cards fill slots the user lays out; app and pass/fail ones are fixed. */
export function layoutEditable(card: CardDefinition): boolean {
  const { source } = card;
  return (
    !!card.builtIn ||
    source.kind === 'model' ||
    source.kind === 'agent' ||
    (source.kind === 'check' && source.mode === 'json')
  );
}

export function createCardDraft(card: CardDefinition) {
  const [draft, setDraft] = createStore<CardDefinition>(structuredClone(unwrap(card)));
  // What a one-click choice took away, given back by the other one: the prompt while the agent
  // fills the card, and the slots of the way a check does not report.
  let parkedModel: ModelSource | undefined;
  let parkedSlots: Partial<Record<CheckSource['mode'], SlotDefinition[]>> = {};
  // Tasks may hold values under these; a new slot must not take them over.
  const savedIds = card.slots.map((slot) => slot.id);

  const indexOf = (slotId: string) => draft.slots.findIndex((slot) => slot.id === slotId);

  /** Replaces the source outright: a store setter merges objects, so a dropped key would stay. */
  const setSource = (source: CardSource) =>
    setDraft(
      produce((d) => {
        d.source = source;
      }),
    );

  const moveSlot = (slotId: string, to: number) =>
    setDraft(
      produce((d) => {
        const [slot] = d.slots.splice(indexOf(slotId), 1);
        d.slots.splice(to, 0, slot);
      }),
    );

  const setPinned = (slotId: string, on: boolean) => {
    const rest = (draft.pinned ?? []).filter((id) => id !== slotId);
    const next = on ? [...rest, slotId] : rest;
    setDraft('pinned', next.length ? next : undefined);
  };

  /** The slot's neighbour among those drawn with it: a hidden slot between two shown ones is no step. */
  function neighbour(slotId: string, by: 1 | -1): SlotDefinition | undefined {
    const slot = draft.slots[indexOf(slotId)];
    const peers = draft.slots.filter((other) => !!other.hidden === !!slot?.hidden);
    return peers[peers.findIndex((other) => other.id === slotId) + by];
  }

  return {
    draft,
    indexOf,
    setName: (name: string) => setDraft('name', name),
    setDescription: (description: string) => setDraft('description', description),
    setSwitch: (key: CardSwitch, on: boolean) => setDraft(key, on || undefined),
    /** Replaced, not merged: a store setter would keep an override the helper dropped. */
    setProject: (projectId: string, on: boolean) => {
      const projects = withProjectSetting(draft, projectId, on);
      setDraft(
        produce((d) => {
          d.projects = projects;
        }),
      );
    },

    setSource,
    /** Hands the card to a model or to the task's agent. */
    fillWith: (kind: 'model' | 'agent') => {
      if (kind === draft.source.kind) return;
      if (kind === 'agent') {
        if (draft.source.kind === 'model') parkedModel = structuredClone(unwrap(draft.source));
        setSource({ kind: 'agent' });
        return;
      }
      setSource(
        parkedModel ?? {
          kind: 'model',
          model: 'default',
          prompt: draft.description,
          inputs: ['prompts', 'agent-message', 'diff'],
          trigger: 'after-turn',
        },
      );
    },
    setCheckMode: (source: CheckSource, mode: CheckSource['mode']) => {
      if (mode === source.mode) return;
      setSource({ ...source, mode });
      parkedSlots[source.mode] = structuredClone(unwrap(draft).slots);
      // Pass/fail has one fixed slot; JSON fills slots the user defines, at first that one.
      const slots =
        parkedSlots[mode] ??
        (mode === 'exit-code' && checkCard({ id: source.checkId, name: '' }).slots);
      if (slots) setDraft('slots', slots);
    },

    setSlot: (slotId: string, patch: Partial<SlotDefinition>) =>
      setDraft('slots', indexOf(slotId), (slot) => ({ ...slot, ...patch })),
    /** Replaced, not merged: a store setter would keep the old type's threshold or add-up. */
    setSlotType: (slotId: string, type: SlotType) =>
      setDraft(
        produce((d) => {
          const index = indexOf(slotId);
          const { id, label, hint, hidden } = d.slots[index];
          d.slots[index] = { id, label, type, ...(hint && { hint }), ...(hidden && { hidden }) };
        }),
      ),
    canStep: (slotId: string, by: 1 | -1) => !!neighbour(slotId, by),
    stepSlot: (slotId: string, by: 1 | -1) => {
      const next = neighbour(slotId, by);
      if (next) moveSlot(slotId, indexOf(next.id));
    },
    showSlot: (slotId: string) => setDraft('slots', indexOf(slotId), 'hidden', undefined),
    /** Dropped on another slot: takes its place, and shows in the card if that one does. */
    dropSlot: (slotId: string, index: number) => {
      const hidden = draft.slots[index].hidden;
      moveSlot(slotId, index);
      setDraft('slots', indexOf(slotId), 'hidden', hidden);
    },
    /** Adds a line at the end; returns its id. */
    addSlot: (): string => {
      const id = freeCardId('line', new Set([...savedIds, ...draft.slots.map((slot) => slot.id)]));
      setDraft('slots', (slots) => [...slots, { id, type: 'line', label: 'New slot' }]);
      return id;
    },
    /** Returns the slot to go on with, the next one as drawn; a card's last slot stays. */
    removeSlot: (slotId: string): string => {
      const next = neighbour(slotId, 1) ?? neighbour(slotId, -1);
      const goOn = next ?? draft.slots.find((slot) => slot.id !== slotId);
      if (!goOn) return slotId;
      setDraft('slots', (slots) => slots.filter((slot) => slot.id !== slotId));
      setPinned(slotId, false);
      return goOn.id;
    },
    setPinned,

    /** Takes a drafted card's description, source and slots; the name, places and the pins that still exist stay. */
    applyLayout: (layout: CardDefinition) => {
      const ids = new Set(layout.slots.map((slot) => slot.id));
      const pinned = draft.pinned?.filter((id) => ids.has(id));
      parkedModel = undefined;
      parkedSlots = {};
      setDraft(
        produce((d) => {
          d.description = layout.description;
          d.source = layout.source;
          d.slots = layout.slots;
          d.pinned = pinned?.length ? pinned : undefined;
        }),
      );
    },
    /**
     * Puts the default score list and findings in front, in place of any slot
     * using their ids; false when that would push out one of the user's.
     */
    restoreMergeSlots: (): boolean => {
      const evidence = defaultConfidenceSlots().filter((slot) => MERGE_SLOTS.has(slot.id));
      const rest = unwrap(draft).slots.filter((slot) => !MERGE_SLOTS.has(slot.id));
      if (evidence.length + rest.length > SLOT_LIMITS.slots) return false;
      setDraft('slots', [...evidence, ...rest]);
      return true;
    },

    /** The draft as it would be saved: clipped and checked the way a reload restores it. */
    tidied: (): CardDefinition | undefined =>
      restoreCardDefinitions(persistCardDefinitions([unwrap(draft)])).find(
        (entry) => entry.id === draft.id && entry.builtIn === draft.builtIn,
      ),
  };
}

export type CardDraft = ReturnType<typeof createCardDraft>;
