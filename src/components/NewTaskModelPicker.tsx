import type { JSX } from 'solid-js';
import { ModelMenu } from './ModelMenu';
import { ASK_CODE_CLAUDE_MODELS, type ModelProvider } from '../../electron/shared/ask-code-models';
import { reasoningEffortLabel } from '../../electron/shared/chat-messages';
import { codexModels, loadCodexModels } from '../lib/codex-models';
import { effortInArgs, modelInArgs } from '../lib/agent-args';
import { effortChoices } from '../lib/ask-code-model';
import { theme } from '../lib/theme';
import type { AgentDef } from '../ipc/types';

/** A small button for a row of actions: a routine action stays quiet. */
const COMPACT_STYLE: JSX.CSSProperties = {
  'flex-shrink': '0',
  'white-space': 'nowrap',
  padding: '3px 10px',
  background: 'transparent',
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-sm)',
  color: theme.fgMuted,
  'font-size': '12px',
  cursor: 'pointer',
};

/** The models a task's agent can be started with. */
export function taskModelRows(provider: ModelProvider) {
  return provider === 'claude'
    ? ASK_CODE_CLAUDE_MODELS.map((model) => ({ value: model, label: model }))
    : codexModels().map((model) => ({
        value: model.slug,
        label: model.displayName,
        title: model.slug,
      }));
}

export function taskEffortRows(provider: ModelProvider, model: string) {
  return effortChoices(provider, model).map((value) => ({
    value,
    label: reasoningEffortLabel(value),
  }));
}

/** The picked level, or the default when the new model does not take it. */
export function effortForModel(provider: ModelProvider, model: string, effort: string): string {
  return effortChoices(provider, model).includes(effort) ? effort : '';
}

export const defaultRowLabel = (configured: string) =>
  configured ? `Default (${configured})` : 'Default';

/**
 * Model and reasoning level for a suggested task, in one small button. Empty means
 * "Default": no flag is added, so the agent runs whatever its own args or CLI configure.
 */
export function NewTaskModelPicker(props: {
  agent: AgentDef;
  provider: ModelProvider;
  model: string;
  effort: string;
  onChange: (model: string, effort: string) => void;
  disabled?: boolean;
}) {
  const models = () => taskModelRows(props.provider);
  // Names only what is set: the chosen value, else what the agent's own args set.
  const modelText = () => {
    // One asked for in Project chat is named here before any menu opens and loads the names.
    if (props.provider === 'codex' && props.model) loadCodexModels();
    return (
      models().find((choice) => choice.value === props.model)?.label ||
      props.model ||
      modelInArgs(props.agent.args) ||
      'Default model'
    );
  };
  const effortText = () => {
    const effort = props.effort || effortInArgs(props.agent.args);
    return effort ? ` · ${reasoningEffortLabel(effort)}` : '';
  };
  return (
    <ModelMenu
      label="Task model"
      text={`${modelText()}${effortText()}`}
      title="Model and reasoning level this task's agent starts with"
      class="btn-secondary btn-with-icon"
      groups={[
        {
          heading: props.provider === 'claude' ? 'Claude Code' : 'Codex',
          choices: [
            { value: '', label: defaultRowLabel(modelInArgs(props.agent.args)) },
            ...models(),
          ],
        },
      ]}
      value={props.model}
      onSelect={(model) =>
        props.onChange(model, effortForModel(props.provider, model, props.effort))
      }
      section={{
        heading: 'Reasoning',
        choices: [
          { value: '', label: defaultRowLabel(effortInArgs(props.agent.args)) },
          ...taskEffortRows(props.provider, props.model),
        ],
        value: props.effort,
        onSelect: (effort) => props.onChange(props.model, effort),
      }}
      onOpen={loadCodexModels}
      disabled={props.disabled}
      style={COMPACT_STYLE}
    />
  );
}
