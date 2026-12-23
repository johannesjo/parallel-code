import { For, Show, createSignal, createEffect, createUniqueId, on } from 'solid-js';
import type { JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';
import { DialogTabs, dialogTabId, dialogTabPanelId } from './DialogTabs';
import { getAvailableTerminalFonts, fetchAvailableTerminalFonts } from '../lib/fonts';
import { theme } from '../lib/theme';
import { store, clearSettingsTabRequest } from '../store/store';
import { mod } from '../lib/platform';
import type { SettingsTab } from '../store/types';
import { GeneralSettings } from './settings/GeneralSettings';
import { AppearanceSettings } from './settings/AppearanceSettings';
import { TerminalChatSettings } from './settings/TerminalChatSettings';
import { AgentSettings } from './settings/AgentSettings';
import { OrchestrationSettings } from './settings/OrchestrationSettings';
import { TaskSettings } from './settings/TaskSettings';
import { CardsSettings } from './settings/CardsSettings';
import { QuestionSettings } from './settings/QuestionSettings';
import { IntegrationSettings } from './settings/IntegrationSettings';
import { ExperimentalSettings } from './settings/ExperimentalSettings';
import './settings/settings.css';

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

function ensureSelectedFont(available: string[]): string[] {
  if (available.includes(store.terminalFont)) return available;
  return [store.terminalFont, ...available];
}

export function SettingsDialog(props: SettingsDialogProps) {
  const titleId = createUniqueId();
  const [fonts, setFonts] = createSignal<string[]>(ensureSelectedFont(getAvailableTerminalFonts()));
  const [activeTab, setActiveTab] = createSignal<SettingsTab>('general');

  /** The app first, then agents, what happens to a task, and what is around it. */
  const pages: { id: SettingsTab; label: string; content: () => JSX.Element }[] = [
    { id: 'general', label: 'General', content: () => <GeneralSettings /> },
    { id: 'appearance', label: 'Appearance', content: () => <AppearanceSettings /> },
    {
      id: 'terminal',
      label: 'Terminal and chat',
      content: () => <TerminalChatSettings fonts={fonts()} />,
    },
    { id: 'agents', label: 'Agents', content: () => <AgentSettings /> },
    { id: 'orchestration', label: 'Orchestration', content: () => <OrchestrationSettings /> },
    { id: 'tasks', label: 'Tasks', content: () => <TaskSettings /> },
    { id: 'cards', label: 'Cards', content: () => <CardsSettings /> },
    { id: 'questions', label: 'Q&A and tours', content: () => <QuestionSettings /> },
    { id: 'integrations', label: 'Integrations', content: () => <IntegrationSettings /> },
    { id: 'experimental', label: 'Experimental', content: () => <ExperimentalSettings /> },
  ];

  createEffect(() => {
    const tab = store.settingsTabRequest;
    if (!tab) return;
    setActiveTab(tab);
    clearSettingsTabRequest();
  });

  // Fetch system fonts when the dialog opens
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open) {
          fetchAvailableTerminalFonts().then((available) =>
            setFonts(ensureSelectedFont(available)),
          );
        }
      },
    ),
  );

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      width="860px"
      zIndex={1100}
      labelledBy={titleId}
      // Fixed height: switching pages must not resize the dialog under the pointer.
      panelStyle={{
        'max-width': 'calc(100vw - 32px)',
        height: 'min(720px, calc(100vh - 32px))',
        'max-height': 'calc(100vh - 32px)',
        padding: '24px',
        gap: '16px',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          'flex-shrink': '0',
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'space-between',
        }}
      >
        <div style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}>
          <h2
            id={titleId}
            style={{
              margin: '0',
              'font-size': '17px',
              color: theme.fg,
              'font-weight': '600',
            }}
          >
            Settings
          </h2>
          <kbd
            title="Shortcut for Settings"
            style={{
              background: theme.bgInput,
              border: `1px solid ${theme.border}`,
              'border-radius': 'var(--radius-xs)',
              padding: '1px 6px',
              'font-family': "'JetBrains Mono', monospace",
              'font-size': '12px',
              color: theme.fgMuted,
            }}
          >
            {mod}+,
          </kbd>
        </div>
        <DialogCloseButton label="Close settings" onClick={() => props.onClose()} />
      </div>

      <div class="settings-body">
        <DialogTabs
          tabs={pages}
          active={activeTab()}
          onChange={setActiveTab}
          idPrefix="settings"
          label="Settings pages"
          orientation="vertical"
        />
        <For each={pages}>
          {(page) => (
            <Show when={activeTab() === page.id}>
              <div
                id={dialogTabPanelId('settings', page.id)}
                class="settings-page"
                role="tabpanel"
                aria-labelledby={dialogTabId('settings', page.id)}
                data-dialog-scroll
              >
                {page.content()}
              </div>
            </Show>
          )}
        </For>
      </div>
    </Dialog>
  );
}
