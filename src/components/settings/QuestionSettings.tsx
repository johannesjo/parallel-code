import { Show, createEffect } from 'solid-js';
import {
  ASK_CODE_CLAUDE_MODELS,
  ASK_CODE_MINIMAX_MODELS,
  type AskCodeProvider,
} from '../../../electron/shared/ask-code-models';
import { modelToRun } from '../../lib/ask-code-model';
import { codexModels, loadCodexModels } from '../../lib/codex-models';
import { setAskCodeModel, setAskCodeProvider, setMinimaxApiKey, store } from '../../store/store';
import {
  SettingsGroup,
  SettingsSection,
  SettingsSelect,
  SettingsText,
  type SettingsOption,
} from './settings-ui';
import { VoiceSettings } from './VoiceSettings';

const PROVIDERS: SettingsOption<AskCodeProvider>[] = [
  { value: 'claude', label: 'Claude Code (claude CLI)' },
  { value: 'codex', label: 'Codex (codex CLI)' },
  { value: 'minimax', label: 'MiniMax' },
];

/** What each provider needs, shown with the select that picks it. */
const PROVIDER_HINTS: Record<AskCodeProvider, string> = {
  claude: 'Runs the claude CLI. Requires Claude Code to be installed.',
  codex: 'Runs the codex CLI in its read-only sandbox. Requires Codex to be installed.',
  minimax:
    'Sends the selected code, or the diff, file or document a tour is about, to the global MiniMax API. Questions are limited to 50,000 characters.',
};

const plain = (model: string): SettingsOption => ({ value: model, label: model });

function askCodeModelOptions(): SettingsOption[] {
  if (store.askCodeProvider === 'codex')
    return codexModels().map((model) => ({ value: model.slug, label: model.displayName }));
  if (store.askCodeProvider === 'claude') return ASK_CODE_CLAUDE_MODELS.map(plain);
  const models: readonly string[] = ASK_CODE_MINIMAX_MODELS;
  // A model saved before the list changed stays selectable.
  return models.includes(store.askCodeModel)
    ? models.map(plain)
    : [...models.map(plain), { value: store.askCodeModel, label: `${store.askCodeModel} (saved)` }];
}

export function QuestionSettings() {
  // The Codex model select is filled from the CLI's cache, read on first need.
  createEffect(() => {
    if (store.askCodeProvider === 'codex') loadCodexModels();
  });

  return (
    <>
      <SettingsSection
        title="Code Q&A and tours"
        description="The model that answers your questions about selected code and writes the tours of changes, plans and documents."
      >
        <SettingsGroup>
          <SettingsSelect
            label="Provider"
            value={store.askCodeProvider}
            options={PROVIDERS}
            onChange={(id) => setAskCodeProvider(id as AskCodeProvider)}
            description={PROVIDER_HINTS[store.askCodeProvider]}
          />
          <SettingsSelect
            label="Model"
            value={modelToRun(store.askCodeProvider, store.askCodeModel)}
            options={askCodeModelOptions()}
            onChange={setAskCodeModel}
          />
          <Show when={store.askCodeProvider === 'minimax'}>
            <SettingsText
              label="MiniMax API key"
              type="password"
              onInput={setMinimaxApiKey}
              placeholder="MINIMAX_API_KEY"
              description="Kept in memory only, so enter it again after a restart."
            />
          </Show>
        </SettingsGroup>
      </SettingsSection>
      <VoiceSettings />
    </>
  );
}
