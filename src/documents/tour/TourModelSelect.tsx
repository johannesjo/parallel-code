import { For, Show, createEffect, on, type JSX } from 'solid-js';
import { modelGroups, modelKey, pickModel } from '../../components/AgentModelMenu';
import { askCodeLabel } from '../../components/understanding/ask-code-label';
import { modelToRun } from '../../lib/ask-code-model';
import { codexModels, loadCodexModels } from '../../lib/codex-models';
import { store } from '../../store/core';

/**
 * The model tours run on, the same preference the Tour model menus elsewhere set.
 * A native select because its list opens above the top-layer Tour options panel,
 * where the app's floating model menu would open beneath it.
 */
export function TourModelSelect(): JSX.Element {
  loadCodexModels();
  const current = () => {
    const provider = store.askCodeProvider;
    return provider === 'minimax'
      ? 'minimax:'
      : `${provider}:${modelToRun(provider, store.askCodeModel)}`;
  };
  // A Codex model its cache no longer lists, or Codex before it lists any.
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
