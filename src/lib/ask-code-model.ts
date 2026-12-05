import {
  ASK_CODE_CLAUDE_EFFORT,
  askCodeEfforts,
  type AskCodeProvider,
} from '../../electron/shared/ask-code-models';
import { store } from '../store/core';
import { codexModels, loadCodexModels } from './codex-models';

/**
 * The model a request runs: the one chosen, else for Codex the one its CLI
 * runs by default, which requests then name explicitly so the app always
 * shows a real model. Empty only while Codex lists none; the CLI chooses then.
 */
export function modelToRun(provider: AskCodeProvider, chosen: string): string {
  if (chosen || provider !== 'codex') return chosen;
  // The name is needed before any menu opens; the list loads once per session.
  loadCodexModels();
  return codexModels().find((model) => model.isDefault)?.slug ?? '';
}

/**
 * The reasoning level a request runs at: the one chosen, else the level the
 * request then names, so the app shows a real level rather than "Default".
 * Empty for MiniMax, and for a Codex model whose cache names no level.
 */
export function effortToRun(provider: AskCodeProvider, model: string, chosen: string): string {
  if (chosen || provider === 'minimax') return chosen;
  if (provider === 'claude') return ASK_CODE_CLAUDE_EFFORT;
  return codexModels().find((choice) => choice.slug === model)?.defaultEffort ?? '';
}

/**
 * Reasoning levels for a provider's model. Codex models differ, so Codex offers
 * only what its cache lists: the picked model's levels, or for the CLI's default
 * model the levels every listed model takes. Without that list it offers none.
 */
export function effortChoices(provider: AskCodeProvider, model: string): readonly string[] {
  const known = askCodeEfforts(provider);
  if (provider !== 'codex') return known;
  const listed = codexModels().filter((choice) => !model || choice.slug === model);
  if (listed.length === 0) return [];
  return known.filter((effort) => listed.every((choice) => choice.efforts?.includes(effort)));
}

/**
 * The level a provider's model runs at: the remembered one if the model takes
 * it, else the one the launch sets itself, else the one requests then name. A
 * level the model does not take stays remembered for the next model that does.
 */
export function chosenEffort(provider: AskCodeProvider, model: string, configured = ''): string {
  return effortToRun(provider, model, rememberedEffort(provider, model) || configured);
}

/**
 * The level a request on the shared model choice names: the remembered one if
 * the model takes it, else none, so the handler runs the level the menus show.
 */
export function effortToSend(provider: AskCodeProvider, chosenModel: string): string | undefined {
  return rememberedEffort(provider, modelToRun(provider, chosenModel)) || undefined;
}

function rememberedEffort(provider: AskCodeProvider, model: string): string {
  const effort = store.askCodeEffort[provider] ?? '';
  return effortChoices(provider, model).includes(effort) ? effort : '';
}
