import { Show } from 'solid-js';
import { answerCardsOffer, openSettingsTab, store, waitingCardChanges } from '../../store/store';
import './cards.css';

/**
 * The one-time offer of the free cards to an install from before cards. Their
 * header only changes once the user says yes; every answer closes it for good.
 * It is one line in the status bar, so it covers no task, and waits while a new
 * task is being written.
 */
export function CardsOffer() {
  const shown = () =>
    store.cardsOfferPending &&
    store.showCards &&
    !store.showNewTaskPanel &&
    // One notice at a time: the shortcut notice first, and an agent's card question,
    // which is waiting on its answer, before this one.
    store.keybindingMigrationDismissed &&
    waitingCardChanges().length === 0;
  return (
    <Show when={shown()}>
      <div class="cards-offer-docked" role="region" aria-label="Cards are here">
        <span class="cards-offer-docked-text">
          <strong>Cards are here:</strong> turn on Diff size, Branch health and Confidence? Free,
          and nothing leaves your machine.
        </span>
        <div class="cards-offer-actions">
          <button type="button" class="btn-secondary" onClick={() => answerCardsOffer(false)}>
            Not now
          </button>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => {
              answerCardsOffer(false);
              openSettingsTab('cards');
            }}
          >
            Settings
          </button>
          <button type="button" class="btn-primary" onClick={() => answerCardsOffer(true)}>
            Turn on
          </button>
        </div>
      </div>
    </Show>
  );
}
