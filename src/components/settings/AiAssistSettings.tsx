import { For, Show, createEffect } from 'solid-js';
import {
  ASK_CODE_CLAUDE_MODELS,
  ASK_CODE_MINIMAX_MODELS,
  type AskCodeProvider,
} from '../../../electron/shared/ask-code-models';
import { codexModels, loadCodexModels } from '../../lib/codex-models';
import { TASK_NAME_MODELS, type TaskNameModelId } from '../../../electron/shared/task-name-model';
import { theme } from '../../lib/theme';
import {
  store,
  setModelTaskNames,
  setTaskNameModel,
  setFinishReview,
  setReviewGuidance,
  setReviewModel,
  setAskCodeProvider,
  setAskCodeModel,
  setMinimaxApiKey,
} from '../../store/store';
import { modelToRun } from '../../lib/ask-code-model';
import { VoiceSettings } from './VoiceSettings';
import { withReviewEffort } from '../../lib/task-review';
import { ReviewModelFields } from '../ReviewModelFields';
import {
  ModelSelect,
  SettingsCard,
  SettingsCheckboxRow,
  SettingsSection,
  settingsFieldStyle,
} from './settings-ui';

/** What each code Q&A provider needs installed, for the row under the select. */
const ASK_CODE_PROVIDER_HINTS: Record<AskCodeProvider, string> = {
  claude:
    'Uses the claude CLI to answer questions about selected code. Requires Claude Code to be installed.',
  codex:
    'Uses the codex CLI to answer questions about selected code. It can read files on this computer, but not change them. Requires Codex to be installed.',
  minimax:
    'Sends selected code and your question to MiniMax’s international service (api.minimax.io), so the key must come from there. Both together can be up to 50,000 characters long.',
};

export function AiAssistSettings() {
  // The Codex model select is filled from the CLI's cache, read on first need.
  createEffect(() => {
    if (store.askCodeProvider === 'codex') loadCodexModels();
  });

  return (
    <>
      <SettingsSection title="Name tasks with a model">
        <SettingsCheckboxRow
          label="Name tasks with a model"
          checked={store.modelTaskNames}
          onChange={setModelTaskNames}
          description="Ask a cheap model for a short title when a task is named from its prompt; sends the prompt to that model's provider. The branch keeps its prompt-based name"
        />
        <Show when={store.modelTaskNames}>
          <ModelSelect
            label="Naming model"
            value={store.taskNameModel}
            choices={TASK_NAME_MODELS}
            onChange={(id) => setTaskNameModel(id as TaskNameModelId)}
          />
        </Show>
      </SettingsSection>
      <SettingsSection title="Review">
        <SettingsCheckboxRow
          label="Offer a review when finishing a task"
          checked={store.finishReview}
          onChange={setFinishReview}
          description="Adds a Review line to the Finish dialog. Nothing runs until you click Run review, which sends your prompts, the branch diff and the picked checks' results to a separate reviewer model that can read but not change the repository, so the task's agent never rates its own work"
        />
        <Show when={store.finishReview}>
          <SettingsCard>
            <div
              data-setting="Reviewer model"
              style={{ display: 'flex', 'align-items': 'center', gap: '10px', 'flex-wrap': 'wrap' }}
            >
              <span style={{ 'font-size': '13px', color: theme.fg, 'white-space': 'nowrap' }}>
                Reviewer model
              </span>
              <ReviewModelFields
                value={withReviewEffort(store.reviewModel)}
                onChange={(change) => setReviewModel({ ...store.reviewModel, ...change })}
                style={{ ...settingsFieldStyle, 'font-size': '13px', cursor: 'pointer' }}
              />
            </div>
            <label
              data-setting="Review guidance"
              style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}
            >
              <span style={{ 'font-size': '13px', color: theme.fg }}>Review guidance</span>
              <span style={{ 'font-size': '12px', color: theme.fgMuted }}>
                Optional notes added to the reviewer's instructions, such as what matters in your
                codebase.
              </span>
              <textarea
                rows={3}
                value={store.reviewGuidance}
                onChange={(e) => setReviewGuidance(e.currentTarget.value)}
                style={{
                  resize: 'vertical',
                  ...settingsFieldStyle,
                  'font-size': '12px',
                  'font-family': 'inherit',
                }}
              />
            </label>
          </SettingsCard>
        </Show>
      </SettingsSection>
      <SettingsSection title="Ask about code">
        <SettingsCard>
          <label
            data-setting="LLM provider"
            style={{
              display: 'flex',
              'align-items': 'center',
              gap: '10px',
            }}
          >
            <span style={{ 'font-size': '13px', color: theme.fg, 'white-space': 'nowrap' }}>
              LLM provider
            </span>
            <select
              value={store.askCodeProvider}
              onChange={(e) => setAskCodeProvider(e.currentTarget.value as AskCodeProvider)}
              style={{
                flex: '1',
                ...settingsFieldStyle,
                'font-size': '13px',
                cursor: 'pointer',
              }}
            >
              <option value="claude">Claude Code (claude CLI)</option>
              <option value="codex">Codex (codex CLI)</option>
              <option value="minimax">MiniMax</option>
            </select>
          </label>
          <label
            data-setting="Model"
            style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}
          >
            <span style={{ 'font-size': '13px', color: theme.fg, 'white-space': 'nowrap' }}>
              Model
            </span>
            <select
              value={modelToRun(store.askCodeProvider, store.askCodeModel)}
              onChange={(e) => setAskCodeModel(e.currentTarget.value)}
              style={{
                flex: '1',
                ...settingsFieldStyle,
                'font-size': '13px',
                cursor: 'pointer',
              }}
            >
              <Show
                when={store.askCodeProvider === 'codex'}
                fallback={
                  <>
                    <For
                      each={
                        store.askCodeProvider === 'minimax'
                          ? ASK_CODE_MINIMAX_MODELS
                          : ASK_CODE_CLAUDE_MODELS
                      }
                    >
                      {(model) => <option value={model}>{model}</option>}
                    </For>
                    <Show
                      when={
                        store.askCodeProvider === 'minimax' &&
                        !(ASK_CODE_MINIMAX_MODELS as readonly string[]).includes(store.askCodeModel)
                      }
                    >
                      <option value={store.askCodeModel}>{store.askCodeModel} (saved)</option>
                    </Show>
                  </>
                }
              >
                <For each={codexModels()}>
                  {(model) => <option value={model.slug}>{model.displayName}</option>}
                </For>
              </Show>
            </select>
          </label>
          <Show when={store.askCodeProvider === 'minimax'}>
            <label
              data-setting="MiniMax API key"
              style={{
                display: 'flex',
                'align-items': 'center',
                gap: '10px',
                'margin-top': '4px',
              }}
            >
              <span style={{ 'font-size': '13px', color: theme.fg, 'white-space': 'nowrap' }}>
                MiniMax API key
              </span>
              <input
                type="password"
                onInput={(e) => setMinimaxApiKey(e.currentTarget.value)}
                placeholder="Your key (forgotten when you quit the app)"
                style={{
                  flex: '1',
                  ...settingsFieldStyle,
                  'font-size': '13px',
                  'font-family': "'JetBrains Mono', monospace",
                }}
              />
            </label>
          </Show>
          <span style={{ 'font-size': '11px', color: theme.fgSubtle }}>
            {ASK_CODE_PROVIDER_HINTS[store.askCodeProvider]}
          </span>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Voice tours">
        <VoiceSettings />
      </SettingsSection>
    </>
  );
}
