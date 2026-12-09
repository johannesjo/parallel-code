import { Show } from 'solid-js';
import { ASK_CODE_CLAUDE_MODELS } from '../../electron/shared/ask-code-models';
import { reasoningEffortLabel } from '../../electron/shared/chat-messages';
import { kanbanAgentTaskId } from '../documents/task-id';
import { modelProvider } from '../lib/agent-args';
import { effortChoices } from '../lib/ask-code-model';
import { codexModels, loadCodexModels } from '../lib/codex-models';
import {
  frontDeskChoice,
  strategistChoice,
  type ModelChoice,
  type ModelProvider,
} from '../lib/project-chat-models';
import { store } from '../store/core';
import { projectChatModels, setProjectChatModels } from '../store/project-chat-models';
import { ModelMenu } from './ModelMenu';

const PROVIDER_NAME: Record<ModelProvider, string> = { claude: 'Claude Code', codex: 'Codex' };

function modelChoices(provider: ModelProvider): Array<{ value: string; label: string }> {
  const models =
    provider === 'claude'
      ? ASK_CODE_CLAUDE_MODELS.map((model) => ({ value: model, label: model }))
      : codexModels().map((model) => ({ value: model.slug, label: model.displayName }));
  return [{ value: '', label: 'Default' }, ...models];
}

function choiceText(provider: ModelProvider, choice: ModelChoice): string {
  const model =
    modelChoices(provider).find((option) => option.value === choice.model)?.label ||
    choice.model ||
    'Default';
  return choice.effort ? `${model} · ${reasoningEffortLabel(choice.effort)}` : model;
}

function effortSection(provider: ModelProvider, choice: ModelChoice) {
  return [
    { value: '', label: 'Default' },
    ...effortChoices(provider, choice.model).map((value) => ({
      value,
      label: reasoningEffortLabel(value),
    })),
  ];
}

/** A level the new model does not take falls back to the CLI's default. */
function withModel(provider: ModelProvider, choice: ModelChoice, model: string): ModelChoice {
  return {
    model,
    effort: effortChoices(provider, model).includes(choice.effort) ? choice.effort : '',
  };
}

// Plain text in the header: a routine choice stays quiet beside the title.
const TRIGGER_STYLE = {
  background: 'transparent',
  border: 'none',
  color: 'var(--fg-muted)',
  'font-size': '12px',
  'white-space': 'nowrap',
  cursor: 'pointer',
} as const;

/**
 * Project chat's two models: the fast front desk it answers with, and the
 * strategist it consults for harder calls. Both apply from its next session.
 */
export function ProjectChatModels(props: { projectId: string }) {
  const saved = () => projectChatModels(props.projectId);
  const provider = (): ModelProvider | undefined => {
    const task = store.tasks[kanbanAgentTaskId(props.projectId)];
    const def = task?.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
    return def && modelProvider(def);
  };
  const strategist = () => strategistChoice(provider(), saved());
  const setFrontDesk = (at: ModelProvider, choice: ModelChoice) =>
    setProjectChatModels(props.projectId, {
      ...saved(),
      frontDesk: { ...saved()?.frontDesk, [at]: choice },
    });
  const setStrategist = (agent: ModelProvider, choice: ModelChoice) =>
    setProjectChatModels(props.projectId, { ...saved(), strategist: { agent, ...choice } });
  return (
    <>
      <Show when={provider()}>
        {(at) => {
          const choice = () => frontDeskChoice(at(), saved());
          return (
            <ModelMenu
              label="Project chat model"
              text={choiceText(at(), choice())}
              title="The model and reasoning level Project chat answers with; a fast one keeps replies quick. Applies from its next session."
              groups={[{ heading: PROVIDER_NAME[at()], choices: modelChoices(at()) }]}
              value={choice().model}
              onSelect={(model) => setFrontDesk(at(), withModel(at(), choice(), model))}
              section={{
                heading: 'Reasoning',
                choices: effortSection(at(), choice()),
                value: choice().effort,
                onSelect: (effort) => setFrontDesk(at(), { ...choice(), effort }),
              }}
              onOpen={loadCodexModels}
              style={TRIGGER_STYLE}
            />
          );
        }}
      </Show>
      <ModelMenu
        label="Strategist model"
        text={`Strategist: ${choiceText(strategist().agent, strategist())}`}
        title="Who Project chat consults for harder calls: splitting a large goal, overlapping tasks, a task that failed twice, architecture or merge order. Applies from its next session."
        // The agent rides in the value, so one list offers both providers' models.
        groups={(['claude', 'codex'] as const).map((agent) => ({
          heading: PROVIDER_NAME[agent],
          choices: modelChoices(agent).map((option) => ({
            ...option,
            value: `${agent}:${option.value}`,
          })),
        }))}
        value={`${strategist().agent}:${strategist().model}`}
        onSelect={(value) => {
          const [agent, model = ''] = value.split(/:(.*)/) as [ModelProvider, string?];
          setStrategist(agent, withModel(agent, strategist(), model));
        }}
        section={{
          heading: 'Reasoning',
          choices: effortSection(strategist().agent, strategist()),
          value: strategist().effort,
          onSelect: (effort) => setStrategist(strategist().agent, { ...strategist(), effort }),
        }}
        onOpen={loadCodexModels}
        style={TRIGGER_STYLE}
      />
    </>
  );
}
