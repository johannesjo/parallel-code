import { For, Show, createSignal, onMount } from 'solid-js';
import { BOTTOM_LINE_CARD_ID, TLDR_CARD_ID } from '../../lib/card-gallery';
import type { CardDefinition } from '../../lib/cards';
import { errMessage } from '../../lib/log';
import { requestAgentCard } from '../../store/card-request';
import { showNotification } from '../../store/notification';
import { agentDraftBlocker } from '../../store/pr-draft';
import { enabledCards, runFinishCards, runFinishCheckCards } from '../../store/store';
import type { Task } from '../../store/types';
import { CardLinkHost } from './CardLinks';
import { CardView } from './CardView';
import { createNow } from './CardsPopover';

/**
 * The task's cards marked "In the Finish dialog", open. Mounting fills the
 * Finish-triggered ones, model and check cards alike. Confidence keeps its own place in the review.
 */
export function FinishCards(props: { task: Task }) {
  const cards = () =>
    finishCards(props.task.projectId).filter((card) => !LEAD_CARD_IDS.includes(card.id));
  const now = createNow();
  onMount(() => {
    runFinishCards(props.task.id);
    void runFinishCheckCards(props.task.id);
  });
  return (
    <Show when={cards().length > 0}>
      <CardLinkHost root={props.task.worktreePath} taskId={props.task.id}>
        <div class="finish-cards">
          <For each={cards()}>
            {(card) => <CardView card={card} task={props.task} now={now()} />}
          </For>
        </div>
      </CardLinkHost>
    </Show>
  );
}

function finishCards(projectId: string) {
  return enabledCards(projectId).filter((card) => card.showAtFinish && !card.builtIn);
}

/** Cards that open the Finish dialog, above the merge options: the glance first, then the detail. */
const LEAD_CARD_IDS: readonly string[] = [TLDR_CARD_ID, BOTTOM_LINE_CARD_ID];

/**
 * The TL;DR and Bottom line cards, when on and marked for Finish: the dialog shows
 * them first, so the verdict is read before the merge options. While the agent has
 * not filled one, a one-line offer to ask for it stands in, so empty rows never
 * push the merge options down.
 */
export function FinishLeadCards(props: { task: Task }) {
  const cards = () => {
    const shown = finishCards(props.task.projectId);
    return LEAD_CARD_IDS.flatMap((id) => shown.filter((card) => card.id === id));
  };
  const now = createNow();
  return (
    <For each={cards()}>
      {(card) => (
        <Show
          when={props.task.cards?.[card.id]}
          // Only the agent can fill an agent card; a user-edited model or check card fills itself.
          fallback={card.source.kind === 'agent' && <AskAgentCard task={props.task} card={card} />}
        >
          <CardLinkHost root={props.task.worktreePath} taskId={props.task.id}>
            <div class="finish-cards finish-bottom-line">
              <CardView card={card} task={props.task} now={now()} />
            </div>
          </CardLinkHost>
        </Show>
      )}
    </For>
  );
}

/** Asks the task's agent to fill a lead card; the card replaces this row once it does. */
function AskAgentCard(props: { task: Task; card: CardDefinition }) {
  const [state, setState] = createSignal<'idle' | 'sending' | 'sent'>('idle');
  const blocker = () => agentDraftBlocker(props.task.id);
  const ask = async () => {
    if (blocker() || state() !== 'idle') return;
    setState('sending');
    try {
      await requestAgentCard(props.task.id, props.card.id);
      setState('sent');
    } catch (err) {
      setState('idle');
      showNotification(`Could not ask for the ${props.card.name}: ${errMessage(err)}`, {
        tone: 'error',
      });
    }
  };
  return (
    <div class="finish-bottom-line-ask">
      <div class="finish-followup finish-followup-quiet">
        <div class="change-tour-row">
          <button
            type="button"
            class="change-tour-action"
            disabled={!!blocker() || state() !== 'idle'}
            aria-busy={state() === 'sending'}
            title="Asks the agent to sum up what you need to know before finishing"
            onClick={() => void ask()}
          >
            <span class="change-tour-action-label">Ask the agent for the {props.card.name}</span>
          </button>
        </div>
      </div>
      {/* The line stays reserved so the merge options do not move as the agent goes busy and idle. */}
      <p role="status">
        {state() === 'sent'
          ? 'Asked. It appears here when the agent answers.'
          : blocker()
            ? `Can't ask yet: ${blocker()?.replace(/[.…]+$/, '')}.`
            : ''}
      </p>
    </div>
  );
}
