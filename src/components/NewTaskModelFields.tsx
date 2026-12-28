import { createEffect, type JSX } from 'solid-js';
import { ModelMenu } from './ModelMenu';
import {
  defaultRowLabel,
  effortForModel,
  taskEffortRows,
  taskModelRows,
} from './NewTaskModelPicker';
import { claudeModelName, type ModelProvider } from '../../electron/shared/ask-code-models';
import { reasoningEffortLabel } from '../../electron/shared/chat-messages';
import { effortInArgs, modelInArgs } from '../lib/agent-args';
import { effortToRun, modelToRun } from '../lib/ask-code-model';
import { createClaudeLaunchModel } from '../lib/claude-launch-model';
import { loadCodexModels, refreshCodexModels } from '../lib/codex-models';
import { sectionLabelStyle } from '../lib/theme';
import { store } from '../store/core';
import type { AgentDef } from '../ipc/types';

/** Settings of the agent's own, which can name another model than the user's and project's. */
const CLAUDE_SETTINGS_ARG = /^--(?:settings|setting-sources)(?:=|$)/;
/** Args that make Codex start with another model or level than its config's top level says. */
const CODEX_CONFIG_ARG = /^(?:-p|--profile|(?:(?:-c|--config)=)?(?:model|profile)=)/;

/** `project-select` gives the triggers the look of the selects around them. */
const TRIGGER_STYLE: JSX.CSSProperties = {
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'space-between',
  gap: '8px',
  'text-align': 'left',
};

function Field(props: { label: string; children: JSX.Element }) {
  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px', 'min-width': '0' }}>
      {/* Not a label: clicking one would open the menu. */}
      <span style={sectionLabelStyle}>{props.label}</span>
      {props.children}
    </div>
  );
}

/**
 * Model and reasoning level of the New task form, side by side. Left on the
 * default, no flag is added and each field names what the agent then runs.
 */
export function NewTaskModelFields(props: {
  agent: AgentDef;
  provider: ModelProvider;
  projectPath: string | undefined;
  projectId: string | undefined;
  /** A container has its own CLI and settings, so this computer's defaults say nothing. */
  inDocker: boolean;
  model: string;
  effort: string;
  onChange: (model: string, effort: string) => void;
}) {
  const configuredModel = () => modelInArgs(props.agent.args);
  const claudeDefaultsApply = () =>
    !props.inDocker && !props.agent.args.some((arg) => CLAUDE_SETTINGS_ARG.test(arg));
  const claudeLaunch = (model: string) =>
    props.provider === 'claude' && props.projectPath && claudeDefaultsApply()
      ? {
          command: props.agent.command,
          cwd: props.projectPath,
          model: model || undefined,
          envFile: store.agentEnvFiles[props.agent.id],
          projectId: props.projectId,
        }
      : undefined;
  const claudeDefault = createClaudeLaunchModel(() => claudeLaunch(configuredModel()));
  // Names the version behind an alias such as "opus", and that model's own default level.
  const claudePicked = createClaudeLaunchModel(() =>
    props.model ? claudeLaunch(props.model) : undefined,
  );
  createEffect(() => {
    if (props.provider === 'codex') refreshCodexModels();
  });

  const models = () => taskModelRows(props.provider);
  const modelName = (model: string) =>
    models().find((row) => row.value === model)?.label ?? claudeModelName(model);
  const codexDefaultsApply = () =>
    !props.inDocker && !props.agent.args.some((arg) => CODEX_CONFIG_ARG.test(arg));
  /** What runs while no model is picked; empty until known. */
  const defaultModel = () => {
    if (props.provider === 'claude') return claudeDefault()?.model ?? configuredModel();
    return configuredModel() || (codexDefaultsApply() ? modelToRun('codex', '') : '');
  };
  /** The level the shown model runs at while none is picked; empty until known. */
  const defaultEffort = () => {
    const configured = effortInArgs(props.agent.args);
    if (configured || props.inDocker) return configured;
    if (props.provider === 'claude')
      return (props.model ? claudePicked() : claudeDefault())?.effort ?? '';
    return codexDefaultsApply() ? effortToRun('codex', props.model || defaultModel(), '') : '';
  };
  const defaultModelName = () => defaultModel() && modelName(defaultModel());
  const defaultEffortName = () => defaultEffort() && reasoningEffortLabel(defaultEffort());

  const modelText = () => {
    if (props.model) return modelName(claudePicked()?.model ?? props.model);
    return defaultModelName() ? `${defaultModelName()} (default)` : 'Default model';
  };
  const effortText = () => {
    if (props.effort) return reasoningEffortLabel(props.effort);
    return defaultEffortName() ? `${defaultEffortName()} (default)` : 'Default';
  };

  return (
    <div
      style={{
        display: 'grid',
        'grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
        gap: '12px',
      }}
    >
      <Field label="Model">
        <ModelMenu
          label="Task model"
          text={modelText()}
          title={`Model this task's agent starts with: ${modelText()}`}
          class="project-select"
          matchTriggerWidth
          groups={[
            {
              heading: props.provider === 'claude' ? 'Claude Code' : 'Codex',
              choices: [{ value: '', label: defaultRowLabel(defaultModelName()) }, ...models()],
            },
          ]}
          value={props.model}
          onSelect={(model) =>
            props.onChange(model, effortForModel(props.provider, model, props.effort))
          }
          onOpen={loadCodexModels}
          style={TRIGGER_STYLE}
        />
      </Field>
      <Field label="Reasoning">
        <ModelMenu
          label="Task reasoning"
          text={effortText()}
          title={`Reasoning level this task's agent starts with: ${effortText()}`}
          class="project-select"
          matchTriggerWidth
          groups={[
            {
              heading: 'Reasoning',
              choices: [
                { value: '', label: defaultRowLabel(defaultEffortName()) },
                ...taskEffortRows(props.provider, props.model),
              ],
            },
          ]}
          value={props.effort}
          onSelect={(effort) => props.onChange(props.model, effort)}
          onOpen={loadCodexModels}
          style={TRIGGER_STYLE}
        />
      </Field>
    </div>
  );
}
