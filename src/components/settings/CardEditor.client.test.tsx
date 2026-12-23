import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confidenceCard, type CardDefinition } from '../../lib/cards';

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));
vi.mock('../../lib/model-request', () => ({ startModelRequest: mockRequest }));
vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../../store/check-suite-state', () => ({
  getProjectChecks: () => [],
  getTaskChecks: () => [],
}));

import { setStore, store } from '../../store/core';
import { clickBesideDialog, typeInto } from '../dialog-test-helpers';
import { CardsSettings } from './CardsSettings';

const RISKS: CardDefinition = {
  id: 'risks',
  name: 'Risks',
  description: 'risks in the change',
  source: {
    kind: 'model',
    model: 'default',
    prompt: 'List risks.',
    inputs: ['diff'],
    trigger: 'after-turn',
  },
  slots: [
    { id: 'risks', type: 'items', label: 'Risks' },
    { id: 'old', type: 'line', label: 'Old note' },
  ],
  enabled: true,
};

let dispose: (() => void) | undefined;
beforeEach(() => {
  mockRequest.mockReset();
  setStore('showCards', true);
  setStore('projects', [
    { id: 'p1', name: 'One', path: '/one' },
    { id: 'p2', name: 'Two', path: '/two' },
  ] as never);
  setStore('cardDefinitions', [structuredClone(RISKS)]);
  setStore('tasks', {
    t1: {
      id: 't1',
      name: 'First task',
      agentIds: [],
      shellAgentIds: [],
      cards: {
        risks: {
          values: { risks: { type: 'items', items: [] }, old: { type: 'line', text: 'x' } },
          at: 1,
        },
      },
    },
  } as never);
  dispose = render(() => <CardsSettings />, document.body);
});
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  // A plain object would be merged in, leaving this test's tasks to the next.
  setStore('tasks', reconcile({}));
  setStore('activeTaskId', null);
});

const button = (name: string) => {
  const found = [...document.body.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
};
/** The editor's Add card, which the list's button of the same name comes before. */
const addInEditor = () => {
  const dialogs = document.body.querySelectorAll('[role="dialog"]');
  const found = [...(dialogs[dialogs.length - 1]?.querySelectorAll('button') ?? [])].find(
    (b) => b.textContent?.trim() === 'Add card',
  );
  if (!found) throw new Error('No Add card button in the editor');
  found.click();
};
/** A gallery tile, found by the card name it leads with. */
const tile = (name: string) => {
  const found = [...document.body.querySelectorAll('.card-tile')].find(
    (b) => b.querySelector('b')?.textContent === name,
  );
  if (!(found instanceof HTMLButtonElement)) throw new Error(`No tile "${name}"`);
  return found;
};
const field = (label: string) => {
  const found = [...document.body.querySelectorAll('label')].find((l) =>
    l.textContent?.trim().startsWith(label),
  );
  const input = found?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!input) throw new Error(`No field "${label}"`);
  return input;
};
const checkbox = (label: string) => {
  const input = field(label);
  if (!(input instanceof HTMLInputElement)) throw new Error(`"${label}" is no checkbox`);
  return input;
};
/** The card as the editor draws it, with what it shows below the task title. */
const stage = () => {
  const found = document.body.querySelector('section[aria-label="Card"]');
  if (!found) throw new Error('No card in the editor');
  return found;
};
/** A slot on the card, which is also what opens its settings. */
const slot = (id: string) => {
  const found = stage().querySelector<HTMLElement>(`[role="option"][data-slot="${id}"]`);
  if (!found) throw new Error(`No slot "${id}"`);
  return found;
};
const slotIds = () =>
  [...stage().querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.dataset.slot);
const press = (el: Element | null, key: string, init: KeyboardEventInit = {}) =>
  el?.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );
/** Picks how the open slot shows its value. */
const retype = (to: string) => {
  const found = document.body.querySelector<HTMLElement>(`[data-slot-type="${to}"]`);
  if (!found) throw new Error(`No slot type "${to}"`);
  found.click();
};
function choose(label: string, value: string): void {
  const select =
    document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`) ??
    [...document.body.querySelectorAll('label')]
      .find((l) => l.textContent?.trim().startsWith(label))
      ?.querySelector('select');
  if (!select) throw new Error(`No select "${label}"`);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}
const barBelowTitle = () => stage().querySelector('.pin-row')?.textContent;
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Add card', () => {
  it('adds a gallery preset through the editor', () => {
    button('Add card').click();
    tile('Decisions').click();
    expect(field('Name').value).toBe('Decisions');
    // Nothing is saved yet, so there is nothing to remove.
    expect(() => button('Remove card')).toThrow('No button "Remove card"');
    addInEditor();
    const added = store.cardDefinitions.find((card) => card.id === 'decisions');
    expect(added).toMatchObject({ enabled: true, slots: [{ type: 'items', addUp: true }] });
  });

  it('keeps the editor open on a stray click on the backdrop', () => {
    button('Add card').click();
    tile('Decisions').click();
    clickBesideDialog();
    expect(field('Name').value).toBe('Decisions');
  });

  it('keeps a typed description open on a stray click, and closes without one', () => {
    button('Add card').click();
    typeInto('[role="dialog"] textarea', 'show the commit count');
    clickBesideDialog();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    typeInto('[role="dialog"] textarea', '');
    clickBesideDialog();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('drafts a card from a description, then adds it', async () => {
    mockRequest.mockReturnValue({
      result: Promise.resolve(
        '{"name":"Next step","source":{"kind":"model","prompt":"Say the next step."},"slots":[{"id":"next","type":"line","label":"Next"}]}',
      ),
      cancel: vi.fn(),
    });
    button('Add card').click();
    type(field('Describe your own'), 'what should happen next');
    button('Draft card').click();
    await vi.waitFor(() => expect(field('Name').value).toBe('Next step'));
    addInEditor();
    expect(store.cardDefinitions.at(-1)).toMatchObject({
      id: 'next-step',
      description: 'what should happen next',
      slots: [{ id: 'next', label: 'Next' }],
    });
  });
  it('opens no editor when the gallery closed while the draft was running', async () => {
    let reply: (text: string) => void = () => {};
    mockRequest.mockReturnValue({
      result: new Promise<string>((resolve) => (reply = resolve)),
      cancel: vi.fn(),
    });
    button('Add card').click();
    type(field('Describe your own'), 'what should happen next');
    button('Draft card').click();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(document.body.textContent).not.toContain('Describe your own');
    reply(
      '{"name":"Next step","source":{"kind":"model","prompt":"x"},"slots":[{"id":"next","type":"line","label":"Next"}]}',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.querySelector('#card-editor-title')).toBeNull();
  });

  it('offers nothing to add once 40 cards exist', () => {
    const many = Array.from({ length: 39 }, (_, i) => ({ ...structuredClone(RISKS), id: `c${i}` }));
    setStore('cardDefinitions', [structuredClone(RISKS), ...many]);
    button('Add card').click();
    expect(document.body.textContent).toContain('40 cards at most');
    tile('Decisions').click();
    // No editor opened; the list's own Add card button is still there.
    expect(document.body.querySelector('#card-editor-title')).toBeNull();
    expect(button('Draft card').disabled).toBe(true);
  });
});

describe('the card list', () => {
  it("shows a model card's prompt on one line and the whole of it on request", () => {
    setStore('cardDefinitions', 0, 'source', { prompt: 'List risks.\nOne per line.' } as never);
    const line = document.body.querySelector<HTMLButtonElement>('.cards-prompt');
    if (!line) throw new Error('No prompt line');
    expect(document.body.querySelector('pre')).toBeNull();
    line.click();
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.querySelector('pre')?.textContent).toBe('List risks.\nOne per line.');
    line.click();
    expect(document.body.querySelector('pre')).toBeNull();
  });
});

describe('the bar below the title', () => {
  it('takes the card summary and single values as pins, counted together on the pins button', () => {
    button('no pins').click();
    (field('Card summary') as HTMLInputElement).click();
    expect(store.cardDefinitions[0].mini).toBe(true);
    expect(button('1 pinned').getAttribute('aria-expanded')).toBe('true');
    (field('Old note') as HTMLInputElement).click();
    expect(store.cardDefinitions[0].pinned).toEqual(['old']);
    expect(button('2 pinned').getAttribute('aria-expanded')).toBe('true');
    (field('Card summary') as HTMLInputElement).click();
    expect(store.cardDefinitions[0]).not.toHaveProperty('mini');
    expect(button('1 pinned').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('The card in the editor', () => {
  it("shows a task's own values, and samples when asked for", () => {
    button('Edit').click();
    // Two labelled slots, so like on a task the first label heads the card instead of its name.
    expect(stage().querySelector('.card-name')).toBeNull();
    expect(slot('risks').textContent).toBe('RisksNone');
    expect(slot('old').textContent).toBe('Old notex');
    choose('Values from', '');
    expect(slot('risks').textContent).toContain('Timeout is not configurable');
    expect(stage().querySelector('.card-meta-state')?.textContent).toBe('1m');
  });

  it('starts with the task the user is on, then offers the newest values first', () => {
    const at = (time: number) => ({
      risks: { values: { old: { type: 'line', text: `at ${time}` } }, at: time },
    });
    setStore('tasks', {
      t1: { id: 't1', name: 'Oldest', cards: at(1) },
      t2: { id: 't2', name: 'Current', cards: at(2) },
      t3: { id: 't3', name: 'Newest', cards: at(3) },
      t4: { id: 't4', name: 'Empty', cards: {} },
    } as never);
    setStore('activeTaskId', 't2');
    button('Edit').click();
    expect([...stage().querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Current',
      'Newest',
      'Oldest',
      'sample values',
    ]);
    expect(slot('old').textContent).toContain('at 2');
    // That task has no risks, so a sample stands in and is marked as one.
    expect(slot('risks').dataset.sample).toBe('');
    expect(slot('risks').getAttribute('aria-label')).toBe('Risks, List: no value yet');
    slot('risks').click();
    field('Show below the task title').click();
    expect(barBelowTitle()).toBe('Risks –');
    expect(slot('old').dataset.sample).toBeUndefined();
  });

  it('keeps the values it opened with while an agent publishes new ones', () => {
    button('Edit').click();
    setStore('tasks', 't1', 'cards', 'risks', 'values', 'old', { type: 'line', text: 'newer' });
    expect(slot('old').textContent).toBe('Old notex');
  });

  it('offers no choice of values while no task has any', () => {
    setStore('tasks', reconcile({}));
    button('Edit').click();
    expect(stage().querySelector('select')).toBeNull();
    expect(stage().querySelector('header')?.textContent).toContain('sample values');
  });

  it('draws the button a task shows under a card filled on demand', () => {
    setStore('cardDefinitions', 0, 'source', {
      kind: 'model',
      model: 'default',
      prompt: 'List risks.',
      inputs: ['diff'],
      trigger: 'manual',
    });
    button('Edit').click();
    const run = stage().querySelector('.card-check button');
    expect(run?.textContent).toBe('Refresh');
    expect(run?.closest('[inert]')).not.toBeNull();
    choose('Runs', 'after-turn');
    expect(stage().querySelector('.card-check')).toBeNull();
  });

  it('draws the command and Run button a task shows under a check card', () => {
    setStore('cardDefinitions', 0, 'source', {
      kind: 'check',
      checkId: 'lint',
      mode: 'exit-code',
      trigger: 'manual',
    });
    button('Edit').click();
    const row = stage().querySelector('.card-check');
    // No project in this test has the check, so it is named by its id.
    expect(row?.querySelector('code')?.textContent).toBe('lint');
    expect(row?.querySelector('button')?.textContent).toBe('Run again');
  });

  it('comes ahead of the settings, with the controls drawn on it out of reach', () => {
    // A text slot shows a Copy button, the one control a card's value can carry.
    setStore('cardDefinitions', 0, 'slots', 1, 'type', 'text');
    button('Edit').click();
    // First in the dialog: read first beside the settings, and on top when a narrow window stacks them.
    const follows = stage().compareDocumentPosition(field('Name')) & 4; // DOCUMENT_POSITION_FOLLOWING
    expect(follows).toBe(4);
    const copy = [...slot('old').querySelectorAll('button')];
    expect(copy.map((b) => b.textContent)).toContain('Copy');
    expect(copy.filter((b) => !b.closest('[inert]'))).toEqual([]);
    // Inert hides the drawing from a screen reader, so the slot says it in words.
    expect(slot('risks').getAttribute('aria-label')).toBe('Risks, List: None');
  });

  it('shows what goes below the task title', () => {
    button('Edit').click();
    expect(barBelowTitle()).toBe('Nothing from this card yet');
    slot('risks').click();
    field('Show below the task title').click();
    expect(barBelowTitle()).toBe('Risks None');
  });
});

describe('Slots', () => {
  it('opens the settings of a slot picked on the card, and those of the card beside it', () => {
    button('Edit').click();
    slot('old').click();
    expect(slot('old').getAttribute('aria-selected')).toBe('true');
    expect(field('Label').value).toBe('Old note');
    type(field('Label'), 'Newer note');
    expect(slot('old').querySelector('.slot-label')?.textContent).toBe('Newer note');
    stage().querySelector<HTMLElement>('.card')?.click();
    expect(field('Name').value).toBe('Risks');
    expect(slot('old').getAttribute('aria-selected')).toBe('false');
  });

  it('adds, retypes and removes slots, then saves the layout', () => {
    button('Edit').click();
    button('Add slot').click();
    // Ready to be named.
    expect(document.activeElement).toBe(field('Label'));
    retype('score');
    slot('old').click();
    button('Remove slot').click();
    expect(slot('line').getAttribute('aria-selected')).toBe('true');
    button('Save').click();
    expect(store.cardDefinitions[0].slots).toEqual([
      { id: 'risks', type: 'items', label: 'Risks' },
      { id: 'line', type: 'score', label: 'New slot' },
    ]);
  });

  it('keeps the last slot', () => {
    setStore('cardDefinitions', 0, 'slots', [{ id: 'risks', type: 'items', label: 'Risks' }]);
    button('Edit').click();
    slot('risks').click();
    // Kept in the Tab order, so it says why; a disabled button would drop the keyboard.
    expect(button('Remove slot').getAttribute('aria-disabled')).toBe('true');
    expect(button('Remove slot').title).toBe('A card needs one slot');
    button('Remove slot').click();
    press(slot('risks'), 'Delete');
    expect(slotIds()).toEqual(['risks']);
  });

  it('forgets a threshold when its slot changes type and back', () => {
    button('Edit').click();
    slot('old').click();
    retype('score');
    type(field('Warn below'), '70');
    retype('line');
    retype('score');
    expect(field('Warn below').value).toBe('');
  });

  it('moves between slots, moves them and removes them from the keyboard', () => {
    button('Edit').click();
    slot('risks').click();
    press(slot('risks'), 'ArrowDown');
    expect(document.activeElement).toBe(slot('old'));
    expect(slot('old').getAttribute('aria-selected')).toBe('true');
    press(slot('old'), 'ArrowUp', { altKey: true });
    expect(slotIds()).toEqual(['old', 'risks']);
    expect(document.activeElement).toBe(slot('old'));
    press(slot('old'), 'Enter');
    expect(document.activeElement).toBe(field('Label'));
    press(slot('old'), 'Delete');
    expect(slotIds()).toEqual(['risks']);
    expect(document.activeElement).toBe(slot('risks'));
  });

  it('leaves a picked slot on Escape, and closes the editor only on the next', () => {
    button('Edit').click();
    slot('old').click();
    slot('old').focus();
    press(document.activeElement, 'Escape');
    expect(slot('old').getAttribute('aria-selected')).toBe('false');
    press(document.activeElement, 'Escape');
    expect(document.body.querySelector('#card-editor-title')).toBeNull();
  });

  it('goes back from a field of a slot on Escape, keeping what was typed', () => {
    button('Edit').click();
    press(slot('old'), 'Enter');
    type(field('Label'), 'Newer note');
    press(document.activeElement, 'Escape');
    expect(field('Name').value).toBe('Risks');
    // On the slot again, so the arrow keys go on from there.
    expect(document.activeElement).toBe(slot('old'));
    expect(slot('old').querySelector('.slot-label')?.textContent).toBe('Newer note');
  });

  it('goes back on Escape wherever the keyboard is, not only from a field', () => {
    button('Edit').click();
    slot('old').click();
    (document.activeElement as HTMLElement | null)?.blur();
    press(document.body, 'Escape');
    expect(field('Name').value).toBe('Risks');
  });

  it('removes one slot a press, however long the key is held', () => {
    button('Edit').click();
    button('Add slot').click();
    press(slot('risks'), 'Delete');
    press(document.activeElement, 'Delete', { repeat: true });
    expect(slotIds()).toEqual(['old', 'line']);
  });

  it('moves the open slot from its settings, but not out of the instruction', () => {
    button('Edit').click();
    slot('old').click();
    press(field('Instruction for the model'), 'ArrowUp', { altKey: true });
    expect(slotIds()).toEqual(['risks', 'old']);
    press(button('Move up'), 'ArrowUp', { altKey: true });
    expect(slotIds()).toEqual(['old', 'risks']);
    press(document.querySelector('[data-slot-type="line"]'), 'ArrowDown', { altKey: true });
    expect(slotIds()).toEqual(['risks', 'old']);
    expect(slot('old').dataset.type).toBe('line');
  });

  it('gives a new slot neither the pin nor the stored value of one removed', () => {
    setStore('cardDefinitions', 0, 'slots', 1, { id: 'line', type: 'line', label: 'Old note' });
    setStore('cardDefinitions', 0, 'pinned', ['line']);
    button('Edit').click();
    slot('line').click();
    button('Remove slot').click();
    button('Add slot').click();
    expect(slotIds()).toEqual(['risks', 'line-2']);
    expect(checkbox('Show below the task title').checked).toBe(false);
    button('Save').click();
    expect(store.cardDefinitions[0]).not.toHaveProperty('pinned');
  });

  it('keeps an instruction to the one line it is saved as', () => {
    button('Edit').click();
    slot('old').click();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field('Instruction for the model').dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
  });

  it('takes a slot out of the card, keeping it in reach', () => {
    button('Edit').click();
    slot('old').click();
    field('Show in the card').click();
    const left = stage().querySelector('[aria-label="Slots not shown in the card"]');
    expect(left?.textContent).toBe('Old noteLine');
    expect(slot('old').getAttribute('aria-label')).toBe('Old note, Line, not shown in the card');
    // Its settings stay open, to put it back.
    expect(field('Label').value).toBe('Old note');
    button('Save').click();
    expect(store.cardDefinitions[0].slots[1]).toMatchObject({ id: 'old', hidden: true });
  });

  describe('dragged', () => {
    const drag = async (id: string, onto: () => Element | null) => {
      const start = new Event('dragstart', { bubbles: true });
      const setData = vi.fn();
      Object.defineProperty(start, 'dataTransfer', { value: { setData } });
      slot(id).dispatchEvent(start);
      // The slot counts as held a moment later, once the browser has its picture of it.
      await new Promise((resolve) => setTimeout(resolve));
      for (const type of ['dragover', 'drop'])
        onto()?.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      return setData;
    };

    it('takes the place it is dropped on, and keeps the keyboard', async () => {
      button('Edit').click();
      const setData = await drag('old', () => slot('risks'));
      expect(slotIds()).toEqual(['old', 'risks']);
      expect(document.activeElement).toBe(slot('old'));
      // As plain text, a drop on a text field would type the id into it.
      expect(setData.mock.calls.map(([type]) => type)).not.toContain('text/plain');
    });

    it('shows in an empty card when dropped there', async () => {
      setStore('cardDefinitions', 0, 'slots', (slots) =>
        slots.map((entry) => ({ ...entry, hidden: true as const })),
      );
      button('Edit').click();
      await drag('old', () => stage().querySelector('.card-empty'));
      expect(stage().querySelector('[aria-label="Slots in the card"]')?.textContent).toContain(
        'Old note',
      );
      expect(stage().querySelector('.card-empty')).toBeNull();
    });
  });

  it("edits what a slot asks of the task's agent", () => {
    setStore('cardDefinitions', 0, 'source', { kind: 'agent' });
    setStore('cardDefinitions', 0, 'slots', 1, 'hint', 'One short note.');
    button('Edit').click();
    slot('old').click();
    expect(field('Instruction for the agent').value).toBe('One short note.');
    type(field('Instruction for the agent'), 'At most ten words.');
    button('Save').click();
    expect(store.cardDefinitions[0].slots[1].hint).toBe('At most ten words.');
  });

  it('lets only the label and the place of an app card be changed', () => {
    setStore('cardDefinitions', 0, 'source', { kind: 'app', fact: 'commits' } as never);
    button('Edit').click();
    slot('old').click();
    expect(field('Label').value).toBe('Old note');
    expect(document.body.querySelector('[data-slot-type]')).toBeNull();
    expect(() => field('Instruction for')).toThrow();
    expect(() => button('Remove slot')).toThrow();
    expect(() => button('Add slot')).toThrow();
    press(slot('old'), 'Delete');
    press(slot('old'), 'ArrowUp', { altKey: true });
    expect(slotIds()).toEqual(['risks', 'old']);
  });
});

describe('Card settings', () => {
  it('saves when a check card runs by itself', () => {
    setStore('cardDefinitions', 0, 'source', {
      kind: 'check',
      checkId: 'lint',
      mode: 'exit-code',
      trigger: 'manual',
    });
    button('Edit').click();
    choose('Runs', 'finish');
    button('Save').click();
    expect(store.cardDefinitions[0].source).toMatchObject({ kind: 'check', trigger: 'finish' });
  });

  it('shows a JSON check the object to write, keyed by slot id', () => {
    setStore('cardDefinitions', 0, 'source', { kind: 'check', checkId: 'lint', mode: 'json' });
    button('Edit').click();
    const example = document.body.querySelector('pre[aria-label="Example output"]');
    expect(JSON.parse(example?.textContent ?? '')).toMatchObject({
      risks: [{ text: 'Timeout is not configurable' }, { text: 'Old helper left unused' }],
      old: 'Retries now back off before the third attempt.',
    });
  });

  it("names the one text that steers the card for its reader, and keeps a model's prompt", () => {
    button('Edit').click();
    type(field('Prompt'), 'List the three worst risks.');
    button("The task's agent").click();
    expect(() => field('Prompt')).toThrow();
    expect(field('What the agent is told').value).toBe('risks in the change');
    button('AI model').click();
    expect(field('Prompt').value).toBe('List the three worst risks.');
    button("The task's agent").click();
    type(field('What the agent is told'), 'Only new risks.');
    button('Save').click();
    expect(store.cardDefinitions[0]).toMatchObject({
      source: { kind: 'agent' },
      description: 'Only new risks.',
    });
  });

  it('saves a rename and a project switched off', () => {
    button('Edit').click();
    type(field('Name'), 'Risks found');
    field('Two').click();
    button('Save').click();
    expect(store.cardDefinitions[0]).toMatchObject({
      name: 'Risks found',
      projects: { p2: false },
    });
  });

  it('leaves documents out of the projects list', () => {
    setStore('projects', 1, { kind: 'document', documentPath: 'two.md' });
    button('Edit').click();
    const group = document.body.querySelector('[aria-label="Projects"]');
    expect(group?.textContent).toContain('One');
    expect(group?.textContent).not.toContain('Two');
  });

  it('saves what the card shows below the task title, and switching it off again', () => {
    button('Edit').click();
    field('As a summary below the task title').click();
    // The card's name, then the summary its closed card shows.
    expect(barBelowTitle()).toBe('Risks None · x');
    slot('old').click();
    field('Show below the task title').click();
    button('Save').click();
    expect(store.cardDefinitions[0]).toMatchObject({ mini: true, pinned: ['old'] });
    button('Edit').click();
    field('As a summary below the task title').click();
    slot('old').click();
    field('Show below the task title').click();
    button('Save').click();
    expect(store.cardDefinitions[0]).not.toHaveProperty('mini');
    expect(store.cardDefinitions[0]).not.toHaveProperty('pinned');
  });

  it('offers to hide an empty card only while it fills on its own', () => {
    button('Edit').click();
    field('Only once it has values').click();
    choose('Runs', 'manual');
    expect(() => field('Only once it has values')).toThrow();
  });

  it('clears the check a model card ran first when None is picked', () => {
    setStore('cardDefinitions', 0, 'source', { checkId: 'lint' } as never);
    button('Edit').click();
    choose('Output of a check', '');
    button('Save').click();
    expect(store.cardDefinitions[0].source).not.toHaveProperty('checkId');
  });

  it('switches one project back on, keeping the other override', () => {
    setStore('cardDefinitions', 0, 'projects', { p1: false, p2: false });
    button('Edit').click();
    field('One').click();
    button('Save').click();
    expect(store.cardDefinitions[0].projects).toEqual({ p2: false });
  });
});

describe('Redraft', () => {
  const REPLY =
    '{"name":"Ignored","source":{"kind":"model","prompt":"List risks."},"slots":[{"id":"risks","type":"items","label":"Risks"}]}';
  /** Asks for a new layout; `reply` answers it. */
  const ask = () => {
    let reply: (text: string) => void = () => {};
    mockRequest.mockReturnValue({
      result: new Promise<string>((resolve) => (reply = resolve)),
      cancel: vi.fn(),
    });
    // Open already after a layout was kept.
    if (!document.body.querySelector('[aria-label="Redraft"]')) button('Redraft…').click();
    type(field('Describe the card you want'), 'only the risks');
    button('Draft new layout').click();
    return () => reply(REPLY);
  };
  const newLayout = () =>
    vi.waitFor(() => expect(stage().querySelector('h3')?.textContent).toBe('New layout'));

  it('draws the new layout on the card, and clears values of lost slots once used and saved', async () => {
    setStore('cardDefinitions', 0, 'source', { checkId: 'lint' } as never);
    button('Edit').click();
    ask()();
    await newLayout();
    expect(stage().textContent).not.toContain('Old note');
    // Samples throughout, not the age or values a task has under the same slot id.
    expect(stage().querySelector('.card-meta-state')?.textContent).toBe('1m');
    expect(stage().textContent).toContain('Timeout is not configurable');
    expect(document.body.textContent).toContain('clears the stored values of Old note');
    // Save would keep the layout that is not on show, so it waits for an answer.
    expect(button('Save').disabled).toBe(true);
    button('Use new layout').click();
    button('Save').click();
    expect(store.cardDefinitions[0].slots.map((entry) => entry.id)).toEqual(['risks']);
    expect(store.cardDefinitions[0].name).toBe('Risks');
    expect(store.cardDefinitions[0].description).toBe('only the risks');
    expect(store.cardDefinitions[0].source).not.toHaveProperty('checkId');
    expect(store.tasks.t1.cards?.risks?.values).toEqual({ risks: { type: 'items', items: [] } });
  });

  it('leaves the card as it was when it is kept', async () => {
    button('Edit').click();
    ask()();
    await newLayout();
    button('Keep mine').click();
    expect(slotIds()).toEqual(['risks', 'old']);
    button('Save').click();
    expect(store.cardDefinitions[0]).toMatchObject({ description: RISKS.description });
    expect(store.cardDefinitions[0].slots).toHaveLength(2);
  });

  it('keeps the words, the running draft and its answer while other settings are open', async () => {
    button('Edit').click();
    const reply = ask();
    slot('old').click();
    // The card itself is on show and can be saved.
    expect(stage().querySelector('h3')?.textContent).toBe('Card');
    expect(button('Save').disabled).toBe(false);
    button('Card settings').click();
    expect(button('Drafting…')).toBeDefined();
    reply();
    await vi.waitFor(() => expect(button('See new layout')).toBeDefined());
    button('See new layout').click();
    await newLayout();
    expect(field('Describe the card you want').value).toBe('only the risks');
    button('Use new layout').click();
    expect(slotIds()).toEqual(['risks']);
  });

  it('drops the answer to a second draft once the user keeps their own layout', async () => {
    button('Edit').click();
    ask()();
    await newLayout();
    let reply: (text: string) => void = () => {};
    mockRequest.mockReturnValue({
      result: new Promise<string>((resolve) => (reply = resolve)),
      cancel: vi.fn(),
    });
    button('Draft again').click();
    button('Keep mine').click();
    reply(REPLY);
    await new Promise((resolve) => setTimeout(resolve));
    expect(stage().querySelector('h3')?.textContent).toBe('Card');
    expect(button('Draft new layout')).toBeDefined();
  });

  it('keeps the keyboard in the dialog from one step to the next', async () => {
    button('Edit').click();
    button('Redraft…').click();
    expect(document.activeElement).toBe(field('Describe the card you want'));
    press(document.activeElement, 'Escape');
    expect(document.activeElement).toBe(button('Redraft…'));
    ask()();
    button('Drafting…').focus();
    await newLayout();
    expect(document.activeElement).toBe(button('Draft again'));
    button('Keep mine').click();
    expect(document.activeElement).toBe(field('Describe the card you want'));
    ask()();
    await newLayout();
    button('Use new layout').click();
    expect(document.activeElement).toBe(slot('risks'));
  });

  it('reads the new layout out, slot by slot', async () => {
    button('Edit').click();
    const reply = ask();
    const status = document.body.querySelector('[role="dialog"] [role="status"]');
    // There before its text, or a screen reader would not say it.
    expect(status?.textContent).toBe('');
    reply();
    await newLayout();
    expect(status?.textContent).toContain('The card shows the new layout.');
    expect(
      [...stage().querySelectorAll('[role="listitem"]')].map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Risks, List: 2 items']);
  });

  it('says why a draft failed', async () => {
    mockRequest.mockReturnValue({ result: Promise.reject(new Error('No model')), cancel: vi.fn() });
    button('Edit').click();
    button('Redraft…').click();
    button('Draft new layout').click();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('No model'),
    );
  });
});

describe('Redraft of an agent card', () => {
  it('says that the text replaces what the agent is told', async () => {
    mockRequest.mockReturnValue({
      result: Promise.resolve(
        '{"name":"X","source":{"kind":"agent"},"slots":[{"id":"risks","type":"items","label":"Risks"}]}',
      ),
      cancel: vi.fn(),
    });
    setStore('cardDefinitions', 0, 'source', { kind: 'agent' });
    button('Edit').click();
    button('Redraft…').click();
    button('Draft new layout').click();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[role="status"]')?.textContent).toContain(
        "The task's agent fills it, and is told the text above.",
      ),
    );
  });
});

describe('Edit Confidence', () => {
  beforeEach(() => {
    setStore('cardDefinitions', [confidenceCard(true), structuredClone(RISKS)]);
  });
  const note = () => document.body.querySelector('[role="dialog"] [role="note"]');
  const removeFindings = () => {
    slot('findings').click();
    button('Remove slot').click();
  };

  it('edits its slots like a user card, without a source to pick, Redraft or Remove card', () => {
    button('Edit Confidence').click();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('[aria-label="Filled by"]')).toBeNull();
    expect(() => button('Redraft…')).toThrow();
    expect(dialog?.textContent).not.toContain('Remove card');
    expect(() => button('Remove Confidence')).toThrow();
    expect(slotIds()).toEqual(['scores', 'findings', 'changes', 'keyLine', 'asked']);
    slot('findings').click();
    // What the agent is asked for each slot was sent all along, but could not be read or changed.
    expect(field('Instruction for the agent').value).toContain('block: a confirmed gap');
  });

  it('goes unnamed, as on a task', () => {
    button('Edit Confidence').click();
    expect(stage().querySelector('.card-name')).toBeNull();
  });

  it('warns that removing the findings keeps every task from looking ready to merge', () => {
    button('Edit Confidence').click();
    expect(note()).toBeNull();
    removeFindings();
    expect(note()?.textContent).toContain('no task shows as ready to merge');
    button('Save').click();
    const saved = store.cardDefinitions.find((card) => card.builtIn === 'confidence');
    expect(saved?.slots.map((entry) => entry.id)).toEqual([
      'scores',
      'changes',
      'keyLine',
      'asked',
    ]);
    expect(saved?.source).toEqual({ kind: 'agent' });
  });

  it('asks for room instead of dropping a slot when the layout is full', () => {
    const full = Array.from({ length: 8 }, (_, i) => ({
      id: `line-${i}`,
      type: 'line' as const,
      label: `Line ${i}`,
    }));
    setStore('cardDefinitions', [confidenceCard(true, full), structuredClone(RISKS)]);
    button('Edit Confidence').click();
    expect(button('Add slot').disabled).toBe(true);
    button('Add them back').click();
    expect(slotIds()).toHaveLength(8);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Remove a slot first',
    );
  });

  it('adds the score list and findings back from the note', () => {
    button('Edit Confidence').click();
    removeFindings();
    button('Add them back').click();
    expect(note()).toBeNull();
    button('Save').click();
    const saved = store.cardDefinitions.find((card) => card.builtIn === 'confidence');
    expect(saved?.slots.map((entry) => entry.id)).toEqual([
      'scores',
      'findings',
      'changes',
      'keyLine',
      'asked',
    ]);
  });
});
