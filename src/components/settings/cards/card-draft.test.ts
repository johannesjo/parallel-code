import { describe, expect, it } from 'vitest';
import type { CardDefinition } from '../../../lib/cards';
import { createCardDraft } from './card-draft';

const line = (id: string, hidden?: true) => ({
  id,
  type: 'line' as const,
  label: id,
  ...(hidden && { hidden }),
});
const card = (patch: Partial<CardDefinition> = {}): CardDefinition => ({
  id: 'notes',
  name: 'Notes',
  description: '',
  source: { kind: 'agent' },
  slots: [line('a'), line('b', true), line('c')],
  enabled: true,
  ...patch,
});
const ids = (draft: CardDefinition) => draft.slots.map((slot) => slot.id);

describe('createCardDraft', () => {
  it('leaves the card it was made from alone', () => {
    const saved = card();
    const { setName, setSlot, removeSlot, draft } = createCardDraft(saved);
    setName('Other');
    setSlot('a', { label: 'Other' });
    removeSlot('c');
    expect(draft.name).toBe('Other');
    expect(saved).toEqual(card());
  });

  it('steps past a slot that is not drawn between two that are', () => {
    const { draft, canStep, stepSlot } = createCardDraft(card());
    expect(canStep('a', -1)).toBe(false);
    stepSlot('c', -1);
    expect(ids(draft)).toEqual(['c', 'a', 'b']);
    expect(canStep('b', -1)).toBe(false);
    stepSlot('a', 1);
    expect(ids(draft)).toEqual(['c', 'a', 'b']);
  });

  it('shows or hides a slot like the one it is dropped on', () => {
    const { draft, dropSlot } = createCardDraft(card());
    dropSlot('b', 0);
    expect(draft.slots[0]).toEqual(line('b'));
    const other = createCardDraft(card());
    other.dropSlot('c', 1);
    expect(other.draft.slots).toEqual([line('a'), line('c', true), line('b', true)]);
  });

  it('goes on with the next slot as drawn after removing one', () => {
    const { draft, removeSlot } = createCardDraft(card());
    expect(removeSlot('a')).toBe('c');
    expect(removeSlot('c')).toBe('b');
    expect(removeSlot('b')).toBe('b');
    expect(ids(draft)).toEqual(['b']);
  });

  it('gives a check the slots of each way it can report back', () => {
    const source = { kind: 'check', checkId: 'lint', mode: 'json', trigger: 'finish' } as const;
    const { draft, setCheckMode, setSlot } = createCardDraft(card({ source }));
    setCheckMode(source, 'exit-code');
    expect(draft.slots).toMatchObject([{ type: 'status' }]);
    setSlot(draft.slots[0].id, { label: 'Tests' });
    setCheckMode({ ...source, mode: 'exit-code' }, 'json');
    expect(ids(draft)).toEqual(['a', 'b', 'c']);
    setCheckMode(source, 'exit-code');
    expect(draft.slots).toMatchObject([{ type: 'status', label: 'Tests' }]);
  });

  it('takes a drafted layout without the pins of slots it drops', () => {
    const { draft, applyLayout, tidied } = createCardDraft(
      card({ pinned: ['a', 'c'], mini: true }),
    );
    applyLayout(
      card({ id: 'other', name: 'Other', description: 'new', slots: [line('c'), line('d')] }),
    );
    expect(draft).toMatchObject({ id: 'notes', name: 'Notes', description: 'new', mini: true });
    expect(tidied()).toMatchObject({ pinned: ['c'], slots: [line('c'), line('d')] });
  });

  it('has nothing to save without a slot', () => {
    expect(createCardDraft(card({ slots: [] })).tidied()).toBeUndefined();
  });
});
