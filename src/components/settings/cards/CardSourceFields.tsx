import { For, Match, Show, Switch, createSignal, onCleanup } from 'solid-js';
import { BRIEF_MODELS } from '../../../../electron/shared/task-name-model';
import { exampleCheckOutput } from '../../../lib/card-gallery';
import {
  CARD_LIMITS,
  type CheckTrigger,
  type ModelInput,
  type ModelTrigger,
} from '../../../lib/cards';
import { errMessage, warn as logWarn } from '../../../lib/log';
import { allProjectChecks, store } from '../../../store/store';
import { ToggleButton, ToggleGroup } from '../../ToggleGroup';
import type { CardDraft, CheckSource, ModelSource } from './card-draft';
import { CardCheckbox } from './CardCheckbox';

const INPUTS: { id: ModelInput; label: string }[] = [
  { id: 'task-name', label: 'Task name' },
  { id: 'prompts', label: 'Prompts since last run' },
  { id: 'agent-message', label: "Agent's last message" },
  { id: 'diff', label: 'Branch diff' },
];
const TRIGGERS: { id: ModelTrigger; label: string }[] = [
  { id: 'after-turn', label: 'After each turn' },
  { id: 'manual', label: 'On demand' },
  { id: 'finish', label: 'At Finish' },
];
// Run is always on the card, so every choice includes on demand.
const CHECK_TRIGGERS: { id: CheckTrigger; label: string }[] = [
  { id: 'manual', label: 'On demand' },
  { id: 'finish', label: 'On demand and when Finish opens' },
  { id: 'after-turn', label: 'After each turn, and at Finish' },
];
const WHEN: Record<ModelTrigger, string> = {
  'after-turn': 'After each turn in which something changed',
  manual: 'When you refresh the card',
  finish: 'When the Finish dialog opens',
};

/** "Claude Sonnet" from "Claude Sonnet (claude CLI)": beside another field there is little room. */
const modelName = (source: ModelSource) =>
  BRIEF_MODELS[source.model === 'default' ? store.briefModel : source.model].label.replace(
    / \(.*\)$/,
    '',
  );

function ModelFields(props: { card: CardDraft; source: ModelSource }) {
  const set = (patch: Partial<ModelSource>) => props.card.setSource({ ...props.source, ...patch });
  const toggle = (input: ModelInput, on: boolean) =>
    set({
      inputs: INPUTS.map((i) => i.id).filter((id) =>
        id === input ? on : props.source.inputs.includes(id),
      ),
    });
  return (
    <>
      <label class="card-editor-field card-editor-stack">
        <span class="card-editor-label">Prompt</span>
        <textarea
          class="input-field"
          rows={5}
          maxLength={CARD_LIMITS.prompt}
          value={props.source.prompt}
          onInput={(e) => set({ prompt: e.currentTarget.value })}
        />
      </label>
      <div class="card-editor-field" role="group" aria-label="Model">
        <span class="card-editor-label">Model</span>
        <span class="card-editor-pair">
          <select
            class="input-field"
            aria-label="Model"
            value={props.source.model}
            onChange={(e) => set({ model: e.currentTarget.value as ModelSource['model'] })}
          >
            <option value="default">
              Default ({modelName({ ...props.source, model: 'default' })})
            </option>
            <For each={Object.entries(BRIEF_MODELS)}>
              {([id, model]) => <option value={id}>{model.label}</option>}
            </For>
          </select>
          <select
            class="input-field"
            aria-label="Runs"
            value={props.source.trigger}
            onChange={(e) => set({ trigger: e.currentTarget.value as ModelTrigger })}
          >
            <For each={TRIGGERS}>{(t) => <option value={t.id}>{t.label}</option>}</For>
          </select>
        </span>
      </div>
      <div class="card-editor-field card-editor-field-top" role="group" aria-label="Reads">
        <span class="card-editor-label">Reads</span>
        <span class="card-editor-checks">
          <For each={INPUTS}>
            {(input) => (
              <CardCheckbox
                checked={props.source.inputs.includes(input.id)}
                onChange={(on) => toggle(input.id, on)}
              >
                {input.label}
              </CardCheckbox>
            )}
          </For>
          <label class="card-editor-check card-editor-check-wide">
            <span>Output of a check</span>
            <select
              class="input-field"
              value={props.source.checkId ?? ''}
              onChange={(e) => {
                const { checkId: _old, ...rest } = props.source;
                const checkId = e.currentTarget.value;
                props.card.setSource(checkId ? { ...rest, checkId } : rest);
              }}
            >
              <option value="">None</option>
              <For each={allProjectChecks()}>{(c) => <option value={c.id}>{c.name}</option>}</For>
            </select>
          </label>
        </span>
      </div>
      <p class="card-editor-hint card-editor-model-hint">
        {WHEN[props.source.trigger]}, the ticked content and the card's last values go to{' '}
        {modelName(props.source)}. A check picked here runs first, on this computer, on files the
        agent wrote; in a Docker task only on demand.
      </p>
    </>
  );
}

function AgentFields(props: { card: CardDraft }) {
  return (
    <>
      <label class="card-editor-field card-editor-stack">
        <span class="card-editor-label">What the agent is told</span>
        <textarea
          class="input-field"
          rows={5}
          maxLength={CARD_LIMITS.description}
          value={props.card.draft.description}
          onInput={(e) => props.card.setDescription(e.currentTarget.value)}
        />
      </label>
      <p class="card-editor-hint">
        The agent reads this and each slot's instruction, then fills the card with card_publish.
      </p>
    </>
  );
}

/** What a JSON check writes for the card's slots, ready to copy into its script. */
function CheckOutput(props: { card: CardDraft }) {
  const example = () => exampleCheckOutput(props.card.draft.slots);
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = () => {
    navigator.clipboard.writeText(example()).then(
      () => {
        setCopied(true);
        clearTimeout(timer);
        timer = setTimeout(() => setCopied(false), 2000);
      },
      (error: unknown) => logWarn('cards', 'Copy failed', { error: errMessage(error) }),
    );
  };
  return (
    <div class="card-editor-field card-editor-stack">
      <span class="card-editor-label card-editor-label-row">
        <span>
          The command writes this to the file named by <code>PC_OUT_FILE</code>
        </span>
        <button type="button" class="card-editor-quiet" onClick={copy}>
          {copied() ? 'Copied' : 'Copy'}
        </button>
      </span>
      <pre class="card-editor-example" aria-label="Example output">
        {example()}
      </pre>
    </div>
  );
}

function CheckFields(props: { card: CardDraft; source: CheckSource }) {
  const mode = (id: CheckSource['mode'], label: string, title: string) => (
    <ToggleButton
      pressed={props.source.mode === id}
      title={title}
      onClick={() => props.card.setCheckMode(props.source, id)}
    >
      {label}
    </ToggleButton>
  );
  return (
    <>
      <label class="card-editor-field">
        <span class="card-editor-label">Runs</span>
        <select
          class="input-field"
          value={props.source.trigger}
          onChange={(e) =>
            props.card.setSource({
              ...props.source,
              trigger: e.currentTarget.value as CheckTrigger,
            })
          }
        >
          <For each={CHECK_TRIGGERS}>{(t) => <option value={t.id}>{t.label}</option>}</For>
        </select>
      </label>
      <div class="card-editor-field">
        <span class="card-editor-label">Result</span>
        <ToggleGroup label="Check result">
          {mode('exit-code', 'Pass or fail', 'The card says whether the command passed')}
          {mode('json', 'Its own values', 'The command writes a value for each slot, as JSON')}
        </ToggleGroup>
      </div>
      <p class="card-editor-hint">
        It runs on this computer, on files the agent wrote; in a Docker task only on demand.
      </p>
      <Show when={props.source.mode === 'json'}>
        <CheckOutput card={props.card} />
      </Show>
    </>
  );
}

/**
 * Who fills the card and how. The one text that steers it is named for its
 * reader: a model gets the prompt, the task's agent the card's description.
 */
export function CardSourceFields(props: { card: CardDraft }) {
  const source = () => props.card.draft.source;
  const model = () => {
    const current = source();
    return current.kind === 'model' ? current : undefined;
  };
  const check = () => {
    const current = source();
    return current.kind === 'check' ? current : undefined;
  };
  const checkName = () => {
    const id = check()?.checkId;
    return allProjectChecks().find((c) => c.id === id)?.name ?? id;
  };
  const filledBy = (kind: 'model' | 'agent', label: string, title: string) => (
    <ToggleButton
      pressed={source().kind === kind}
      title={title}
      onClick={() => props.card.fillWith(kind)}
    >
      {label}
    </ToggleButton>
  );
  return (
    <Show
      when={!props.card.draft.builtIn}
      fallback={
        <p class="card-editor-hint">Filled by the agent's rating, or by the review at Finish.</p>
      }
    >
      <div class="card-editor-field">
        <span class="card-editor-label">Filled by</span>
        <Switch>
          <Match when={source().kind === 'model' || source().kind === 'agent'}>
            <ToggleGroup label="Filled by">
              {filledBy('model', 'AI model', 'A model call of its own reads the task')}
              {filledBy('agent', "The task's agent", 'The agent working on the task fills it in')}
            </ToggleGroup>
          </Match>
          <Match when={check()}>
            <span>The check “{checkName()}”</span>
          </Match>
          <Match when={source().kind === 'app'}>
            <span>Facts the app has, live and free</span>
          </Match>
        </Switch>
      </div>
      <Show when={model()}>
        {(current) => <ModelFields card={props.card} source={current()} />}
      </Show>
      <Show when={source().kind === 'agent'}>
        <AgentFields card={props.card} />
      </Show>
      <Show when={check()}>
        {(current) => <CheckFields card={props.card} source={current()} />}
      </Show>
    </Show>
  );
}
