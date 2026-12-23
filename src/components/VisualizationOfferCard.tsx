import './TaskSuggestionCards.css';
import { Show } from 'solid-js';
import { errMessage } from '../lib/log';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import type { Task } from '../store/types';
import { uncover } from '../store/uncover';
import {
  answerVisualizationOffer,
  offerReplaces,
  visualizationOffer,
} from '../store/visualization-offers';
import { toggleVisualizations } from '../store/visualizations';

/**
 * A page this task's agent offers through `visualization_save`, waiting for
 * the user to add it to Visualizations. Added, it runs only when opened, and
 * asks before it acts on agents, as an imported page does.
 */
export function VisualizationOfferCard(props: { task: Task }) {
  const offer = () => visualizationOffer(props.task.id);
  const agentName = () => {
    const agentId = props.task.agentIds[0];
    return (agentId && store.agents[agentId]?.def.name) || 'Its agent';
  };

  function add(name: string) {
    try {
      answerVisualizationOffer(props.task.id, true);
      // A notice, not a line here: removing a line later would resize the terminal.
      showNotification(`Added “${name}” to Visualizations`, {
        tone: 'success',
        action: {
          label: 'Open',
          run: () => {
            toggleVisualizations(true);
            uncover('Visualizations');
          },
        },
      });
    } catch (error) {
      showNotification(`Could not add “${name}”: ${errMessage(error)}`, { tone: 'error' });
    }
  }

  return (
    <Show when={offer()}>
      {(page) => (
        <section class="task-suggestions" aria-label="Offered visualization">
          <article class="task-suggestion" aria-label={`Visualization offered: ${page().name}`}>
            <div class="task-suggestion-label">Visualization</div>
            <div class="task-suggestion-title">{page().name}</div>
            <p class="task-suggestion-tldr">
              {agentName()} offers a page for Visualizations (
              {Math.max(1, Math.round(page().html.length / 1024))} KB).
              <Show when={offerReplaces(page())}> It replaces your page “{page().name}”.</Show>
            </p>
            <div class="task-suggestion-actions">
              <button type="button" class="task-suggestion-start" onClick={() => add(page().name)}>
                Add to Visualizations
              </button>
              <button
                type="button"
                class="task-suggestion-dismiss"
                onClick={() => answerVisualizationOffer(props.task.id, false)}
              >
                Dismiss
              </button>
            </div>
          </article>
        </section>
      )}
    </Show>
  );
}
