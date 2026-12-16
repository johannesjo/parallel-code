// Which models Project chat runs: a fast front desk that plans, routes and
// tracks, and a stronger strategist it consults for the real decisions.
// Pure helpers for the saved choice; the store side is in
// `src/store/project-chat-models.ts`.

import { isAskCodeEffort, isAskCodeModel } from '../../electron/shared/ask-code-models';

/** The providers whose CLI takes a model and reasoning level, and that can answer a consult. */
export type ModelProvider = 'claude' | 'codex';

/** A model and reasoning level; empty means the CLI's own default. */
export interface ModelChoice {
  model: string;
  effort: string;
}

export interface StrategistChoice extends ModelChoice {
  agent: ModelProvider;
}

/** A project's saved choices; unset ones use the defaults below. */
export interface ProjectChatModels {
  /** Per provider, since a Claude model means nothing to Codex when the agent changes. */
  frontDesk?: Partial<Record<ModelProvider, ModelChoice>>;
  strategist?: StrategistChoice;
}

// Anthropic suggests low effort for chat; the front desk leaves code reading to
// tasks and hands real decisions to the strategist. Codex's own default model is
// its fast everyday one, and its slugs change too often to name one here.
const FRONT_DESK: Readonly<Record<ModelProvider, ModelChoice>> = {
  claude: { model: 'sonnet', effort: 'low' },
  codex: { model: '', effort: 'low' },
};

const STRATEGIST: Readonly<Record<ModelProvider, StrategistChoice>> = {
  claude: { agent: 'claude', model: 'opus', effort: 'high' },
  codex: { agent: 'codex', model: '', effort: 'high' },
};

/** What the front desk runs with this provider. */
export function frontDeskChoice(
  provider: ModelProvider,
  saved: ProjectChatModels | undefined,
): ModelChoice {
  return saved?.frontDesk?.[provider] ?? FRONT_DESK[provider];
}

/**
 * Who answers the front desk's consults. By default the same provider as the
 * front desk, so a Codex-only user is never sent to Claude; Claude for an agent
 * that cannot answer a consult itself, such as Copilot.
 */
export function strategistChoice(
  frontDesk: ModelProvider | undefined,
  saved: ProjectChatModels | undefined,
): StrategistChoice {
  return saved?.strategist ?? STRATEGIST[frontDesk ?? 'claude'];
}

function restoreChoice(provider: ModelProvider, value: unknown): ModelChoice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { model, effort } = value as Record<string, unknown>;
  // Both reach a CLI's argv, so only values the CLI accepts survive a restart.
  const modelOk = model === '' || isAskCodeModel(provider, model);
  const effortOk = effort === '' || isAskCodeEffort(provider, effort);
  return modelOk && effortOk ? { model: model as string, effort: effort as string } : undefined;
}

/** Saved choices, keeping the valid ones; undefined when none is. */
export function restoreProjectChatModels(value: unknown): ProjectChatModels | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const desk = (raw.frontDesk ?? {}) as Record<string, unknown>;
  const frontDesk: Partial<Record<ModelProvider, ModelChoice>> = {};
  for (const provider of ['claude', 'codex'] as const) {
    const choice = restoreChoice(provider, desk[provider]);
    if (choice) frontDesk[provider] = choice;
  }
  const agent = (raw.strategist as Record<string, unknown> | undefined)?.agent;
  const provider = agent === 'claude' || agent === 'codex' ? agent : undefined;
  const strategist = provider && restoreChoice(provider, raw.strategist);
  const models: ProjectChatModels = {
    ...(Object.keys(frontDesk).length ? { frontDesk } : {}),
    ...(provider && strategist ? { strategist: { agent: provider, ...strategist } } : {}),
  };
  return Object.keys(models).length ? models : undefined;
}
