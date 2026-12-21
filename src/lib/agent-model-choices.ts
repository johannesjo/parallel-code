// The models and reasoning levels an agent takes for a task's launch: what a phone
// may pick from, and what Project chat's create_task may ask for.

import { IPC } from '../../electron/ipc/channels';
import type { RemoteModelChoice } from '../../electron/remote/protocol';
import {
  ASK_CODE_CLAUDE_MODELS,
  askCodeEfforts,
  type CliModelChoice,
  type CodexModelChoice,
  type ModelChoice,
} from '../../electron/shared/ask-code-models';
import type { AgentDef } from '../ipc/types';
import { modelProvider } from './agent-args';
import { DEFAULT_MODEL_CHOICE } from './agent-handoff';
import { invoke } from './ipc';

/**
 * The Claude aliases and the Codex CLI's cached list, the same choices the
 * desktop model menus offer. Other agents only run with the model their own
 * arguments configure.
 */
export function agentModelChoices(
  agent: AgentDef,
  codexModels: CodexModelChoice[],
): RemoteModelChoice[] {
  const provider = modelProvider(agent);
  const models =
    provider === 'claude'
      ? ASK_CODE_CLAUDE_MODELS.map((model) => ({ id: model, label: model }))
      : provider === 'codex'
        ? codexModels.map((m) => ({ id: m.slug, label: m.displayName }))
        : [];
  return models.map((m) => ({ ...m, efforts: agentEffortChoices(agent, codexModels, m.id) }));
}

export async function codexModelList(): Promise<CodexModelChoice[]> {
  try {
    const list = await invoke<CodexModelChoice[]>(IPC.ListCodexModels);
    return Array.isArray(list) ? list : [];
  } catch {
    // The CLI may not have written its cache yet; the agent still runs with its default.
    return [];
  }
}

/**
 * Reasoning levels as the desktop New task model menu offers them: for Codex
 * only levels every listed model (or the chosen one) takes.
 */
export function agentEffortChoices(
  agent: AgentDef,
  codexModels: CodexModelChoice[],
  model = '',
): readonly string[] {
  const provider = modelProvider(agent);
  if (provider !== 'codex') return provider ? askCodeEfforts(provider) : [];
  const listed = codexModels.filter((m) => !model || m.slug === model);
  if (listed.length === 0) return [];
  return askCodeEfforts('codex').filter((effort) =>
    listed.every((m) => m.efforts?.includes(effort)),
  );
}

/**
 * The model and reasoning level a create_task call asked for; undefined when it
 * named neither, and what it left out stays `current`. One the agent does not
 * take throws the valid values, for the calling agent to correct itself:
 * starting another model than the user asked for, without saying so, would be
 * worse than not starting.
 */
export async function requestedModelChoice(
  agent: AgentDef | undefined,
  wish: Partial<ModelChoice>,
  current: ModelChoice = DEFAULT_MODEL_CHOICE,
): Promise<CliModelChoice | undefined> {
  if (wish.model === undefined && wish.effort === undefined) return undefined;
  const { model = current.model, effort = current.effort } = wish;
  if (!agent) throw new Error('Creating agent not found');
  const provider = modelProvider(agent);
  if (!provider)
    throw new Error(
      `${agent.name} takes no model or effort here, so its tasks run with its own. Leave both out.`,
    );
  const codexModels = provider === 'codex' ? await codexModelList() : [];
  const models = agentModelChoices(agent, codexModels).map((m) => m.id);
  if (model && !models.includes(model))
    throw new Error(
      models.length
        ? `${agent.name} has no model “${model}”. Valid models: ${models.join(', ')}.`
        : `${agent.name} lists no models on this computer yet, so “${model}” cannot be chosen.`,
    );
  const efforts = agentEffortChoices(agent, codexModels, model);
  if (effort && !efforts.includes(effort)) {
    const subject = model ? `${agent.name} with ${model}` : agent.name;
    throw new Error(
      efforts.length
        ? `${subject} takes no effort “${effort}”. Valid efforts: ${efforts.join(', ')}.`
        : `${subject} lists no effort to choose from. Leave effort out.`,
    );
  }
  return { provider, model, effort };
}
