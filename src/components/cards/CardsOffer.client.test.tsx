import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));

import { defaultCards } from '../../lib/app-facts';
import { setStore, store } from '../../store/core';
import { CardsOffer } from './CardsOffer';

const offer = () => document.querySelector('[aria-label="Cards are here"]');
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((entry) => entry.textContent === label);

let dispose: (() => void) | undefined;
beforeEach(() => {
  setStore('cardDefinitions', defaultCards(false));
  setStore({
    cardsOfferPending: true,
    showCards: true,
    keybindingMigrationDismissed: true,
    showNewTaskPanel: false,
  });
  dispose = render(() => <CardsOffer />, document.body);
});
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore({ cardsOfferPending: false, showNewTaskPanel: false, cardDefinitions: [] });
});

it('steps aside while a new task is being written, and comes back after', () => {
  expect(offer()).not.toBeNull();
  setStore('showNewTaskPanel', true);
  expect(offer()).toBeNull();
  setStore('showNewTaskPanel', false);
  expect(offer()).not.toBeNull();
});

it('waits for the keyboard shortcut notice to be dismissed', () => {
  setStore('keybindingMigrationDismissed', false);
  expect(offer()).toBeNull();
});

it('closes for good once answered', () => {
  button('Turn on')?.click();
  expect(store.cardsOfferPending).toBe(false);
  expect(offer()).toBeNull();
});
