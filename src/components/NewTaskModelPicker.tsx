import type { JSX } from 'solid-js';
import { ModelMenu } from './ModelMenu';
import { ASK_CODE_CLAUDE_MODELS } from '../../electron/shared/ask-code-models';
import { reasoningEffortLabel } from '../../electron/shared/chat-messages';
import { codexModels, loadCodexModels } from '../lib/codex-models';
import { effortInArgs, modelInArgs } from '../lib/agent-args';
import { effortChoices } from '../lib/ask-code-model';
import { theme } from '../lib/theme';
import type { AgentDef } from '../ipc/types';

/** A full-width form field; `project-select` gives it the look of the selects around it. */
const FIELD_STYLE: JSX.CSSProperties = {
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'space-between',
  gap: '8px',
  'text-align': 'left',
};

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

/**
 * Model and reasoning level for a new task. Empty means "Default": no flag is
 * added, so the agent runs whatever its own args or CLI configure.
 */
export function NewTaskModelPicker(props: {
  agent: AgentDef;
  provider: 'claude' | 'codex';
  model: string;
  effort: string;
  onChange: (model: string, effort: string) => void;
  disabled?: boolean;
  /** Shows a full-width form field instead of a small button. */
  field?: boolean;
}) {
  const models = () =>
    props.provider === 'claude'
      ? ASK_CODE_CLAUDE_MODELS.map((model) => ({ value: model, label: model }))
      : codexModels().map((model) => ({
          value: model.slug,
          label: model.displayName,
          title: model.slug,
        }));
  const efforts = (model: string) => effortChoices(props.provider, model);
  const defaultLabel = (configured: string) => (configured ? `Default (${configured})` : 'Default');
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
      class={props.field ? 'project-select' : 'btn-secondary btn-with-icon'}
      matchTriggerWidth={props.field}
      groups={[
        {
          heading: props.provider === 'claude' ? 'Claude Code' : 'Codex',
          choices: [{ value: '', label: defaultLabel(modelInArgs(props.agent.args)) }, ...models()],
        },
      ]}
      value={props.model}
      // A level the new model does not take falls back to the default.
      onSelect={(model) =>
        props.onChange(model, efforts(model).includes(props.effort) ? props.effort : '')
      }
      section={{
        heading: 'Reasoning',
        choices: [
          { value: '', label: defaultLabel(effortInArgs(props.agent.args)) },
          ...efforts(props.model).map((value) => ({
            value,
            label: reasoningEffortLabel(value),
          })),
        ],
        value: props.effort,
        onSelect: (effort) => props.onChange(props.model, effort),
      }}
      onOpen={loadCodexModels}
      disabled={props.disabled}
      style={props.field ? FIELD_STYLE : COMPACT_STYLE}
    />
  );
}
