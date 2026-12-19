import { For, Show, createEffect, on, type JSX } from 'solid-js';
import { modelGroups, modelKey, pickModel } from '../../components/AgentModelMenu';
import { askCodeLabel } from '../../components/understanding/ask-code-label';
import { defaultAskCodeModel } from '../../../electron/shared/ask-code-models';
import { reasoningEffortLabel } from '../../../electron/shared/chat-messages';
import { chosenEffort, effortChoices, modelToRun } from '../../lib/ask-code-model';
import { codexModels, loadCodexModels } from '../../lib/codex-models';
import { store } from '../../store/core';
import { setAskCodeEffort } from '../../store/store';

/**
 * The model tours run on, the same preference the Tour model menus elsewhere set.
 * A native select because its list opens above the top-layer Tour options panel,
 * where the app's floating model menu would open beneath it.
 */
export function TourModelSelect(): JSX.Element {
  loadCodexModels();
  const current = () => {
    const provider = store.askCodeProvider;
    const model = modelToRun(provider, store.askCodeModel) || defaultAskCodeModel(provider);
    return `${provider}:${model}`;
  };
  // Keep a saved custom model or an unlisted CLI model visible.
  const listed = () =>
    modelGroups().some((group) => group.choices.some((choice) => modelKey(choice) === current()));
  let select: HTMLSelectElement | undefined;
  // Set once the rows have rendered: Codex rows arrive later, and a value set
  // before its row exists would leave another row showing.
  createEffect(
    on([current, codexModels], ([value]) => {
      if (select) select.value = value;
    }),
  );
  return (
    <label class="docws-tour-model">
      Model
      <select
        ref={select}
        class="docws-select"
        aria-label="Tour model"
        onChange={(e) => pickModel(e.currentTarget.value)}
      >
        <Show when={!listed()}>
          <option value={current()}>
            {askCodeLabel(store.askCodeProvider, store.askCodeModel)}
          </option>
        </Show>
        <For each={modelGroups()}>
          {(group) => (
            <optgroup label={group.heading}>
              <Show when={group.choices.length === 0 && group.empty}>
                {(empty) => <option disabled>{empty()}</option>}
              </Show>
              <For each={group.choices}>
                {(choice) => (
                  <option value={modelKey(choice)} title={choice.title}>
                    {choice.label}
                  </option>
                )}
              </For>
            </optgroup>
          )}
        </For>
      </select>
    </label>
  );
}

/**
 * How hard the tour model reasons, remembered per provider: the same level the
 * reviewer menus set. Stays in place, disabled, for a model without levels, so
 * the code check below it does not jump when the model changes.
 */
export function TourEffortSelect(): JSX.Element {
  const provider = () => store.askCodeProvider;
  const model = () => modelToRun(provider(), store.askCodeModel);
  const choices = () => effortChoices(provider(), model());
  const chosen = () => chosenEffort(provider(), model());
  let select: HTMLSelectElement | undefined;
  createEffect(
    on([chosen, choices], ([value]) => {
      if (select) select.value = value;
    }),
  );
  return (
    <label
      class="docws-tour-model"
      title={choices().length === 0 ? 'This model offers no reasoning levels.' : undefined}
    >
      Reasoning
      <select
        ref={select}
        class="docws-select"
        aria-label="Tour reasoning"
        disabled={choices().length === 0}
        onChange={(e) => setAskCodeEffort(provider(), e.currentTarget.value)}
      >
        {/* The level the run then names when the list lacks it, or none at all. */}
        <Show when={!choices().includes(chosen())}>
          <option value={chosen()}>{chosen() ? reasoningEffortLabel(chosen()) : 'Default'}</option>
        </Show>
        <For each={choices()}>
          {(effort) => <option value={effort}>{reasoningEffortLabel(effort)}</option>}
        </For>
      </select>
    </label>
  );
}
