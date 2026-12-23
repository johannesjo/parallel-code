import { For, Show, createSignal, createEffect, createUniqueId, on } from 'solid-js';
import type { JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';
import { DialogTabs, dialogTabId, dialogTabPanelId, type DialogTab } from './DialogTabs';
import { getAvailableTerminalFonts, fetchAvailableTerminalFonts } from '../lib/fonts';
import { theme } from '../lib/theme';
import { store, clearSettingsTabRequest } from '../store/store';
import { mod } from '../lib/platform';
import type { SettingsTab } from '../store/types';
import {
  createSettingsSearch,
  SettingsSearchField,
  SettingsSearchResults,
} from './settings/SettingsSearch';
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

/** The app first, then agents, what happens to a task, and what is around it. */
export const SETTINGS_TABS: DialogTab<SettingsTab>[] = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'terminal', label: 'Terminal and chat' },
  { id: 'agents', label: 'Agents' },
  { id: 'orchestration', label: 'Orchestration' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'cards', label: 'Cards' },
  { id: 'questions', label: 'Q&A and tours' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'experimental', label: 'Experimental' },
];

function SettingsPage(props: { tab: SettingsTab; hidden: boolean; children: JSX.Element }) {
  let page: HTMLDivElement | undefined;
  // A search hides the page, and a hidden element forgets how far it was scrolled.
  let scrolledTo = 0;
  createEffect(() => {
    if (page && !props.hidden) page.scrollTop = scrolledTo;
  });
  return (
    <div
      ref={page}
      onScroll={(e) => (scrolledTo = e.currentTarget.scrollTop)}
      id={dialogTabPanelId('settings', props.tab)}
      class="settings-page"
      role="tabpanel"
      aria-labelledby={dialogTabId('settings', props.tab)}
      hidden={props.hidden}
      data-dialog-scroll
    >
      {props.children}
    </div>
  );
}

export function SettingsDialog(props: SettingsDialogProps) {
  const titleId = createUniqueId();
  const [fonts, setFonts] = createSignal<string[]>(ensureSelectedFont(getAvailableTerminalFonts()));
  const [activeTab, setActiveTab] = createSignal<SettingsTab>('general');

  const search = createSettingsSearch({
    tabs: SETTINGS_TABS,
    open: () => props.open,
    showTab: setActiveTab,
  });

  const pages: Record<SettingsTab, () => JSX.Element> = {
    general: () => <GeneralSettings />,
    appearance: () => <AppearanceSettings />,
    terminal: () => <TerminalChatSettings fonts={fonts()} />,
    agents: () => <AgentSettings />,
    orchestration: () => <OrchestrationSettings />,
    tasks: () => <TaskSettings />,
    cards: () => <CardsSettings />,
    questions: () => <QuestionSettings />,
    integrations: () => <IntegrationSettings />,
    experimental: () => <ExperimentalSettings />,
  };

  function showTab(tab: SettingsTab) {
    search.clear();
    setActiveTab(tab);
  }

  createEffect(() => {
    const tab = store.settingsTabRequest;
    if (!tab) return;
    showTab(tab);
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
      id="settings"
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
          gap: '12px',
        }}
      >
        <div style={{ flex: '1', display: 'flex', 'align-items': 'center', gap: '10px' }}>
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
        <SettingsSearchField search={search} />
        <DialogCloseButton label="Close settings" onClick={() => props.onClose()} />
      </div>

      <div class="settings-body">
        <DialogTabs
          tabs={SETTINGS_TABS}
          active={activeTab()}
          marked={!search.active()}
          onChange={showTab}
          idPrefix="settings"
          label="Settings pages"
          orientation="vertical"
        />
        {/* Before the pages: the dialog's arrow and page keys scroll the first scroll area. */}
        <Show when={search.active()}>
          <SettingsSearchResults search={search} />
        </Show>
        <For each={SETTINGS_TABS}>
          {(tab) => (
            // A search reads the settings of every page, so all of them are there, hidden.
            <Show when={activeTab() === tab.id || search.active()}>
              <SettingsPage tab={tab.id} hidden={search.active()}>
                {pages[tab.id]()}
              </SettingsPage>
            </Show>
          )}
        </For>
      </div>
    </Dialog>
  );
}
