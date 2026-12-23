import { Show, createSignal, createEffect, createUniqueId, on } from 'solid-js';
import type { JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';
import { DialogTabs, dialogTabId, dialogTabPanelId, type DialogTab } from './DialogTabs';
import { getAvailableTerminalFonts, fetchAvailableTerminalFonts } from '../lib/fonts';
import { theme } from '../lib/theme';
import { store, clearSettingsTabRequest, setDocumentWorkspacesEnabled } from '../store/store';
import { mod } from '../lib/platform';
import { SettingsCheckboxRow, SettingsSection } from './settings/settings-ui';
import {
  createSettingsSearch,
  SettingsSearchField,
  SettingsSearchResults,
} from './settings/SettingsSearch';
import type { SettingsTab } from '../store/types';
import { GeneralSettings } from './settings/GeneralSettings';
import { AppearanceSettings } from './settings/AppearanceSettings';
import { AgentSettings } from './settings/AgentSettings';
import { AiAssistSettings } from './settings/AiAssistSettings';
import { CardsSettings } from './settings/CardsSettings';

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

function ensureSelectedFont(available: string[]): string[] {
  if (available.includes(store.terminalFont)) return available;
  return [store.terminalFont, ...available];
}

export const SETTINGS_TABS: DialogTab<SettingsTab>[] = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'agents', label: 'Agents' },
  { id: 'ai', label: 'AI assist' },
  { id: 'cards', label: 'Cards' },
  { id: 'experimental', label: 'Experimental' },
];

function SettingsTabPanel(props: { tab: SettingsTab; hidden: boolean; children: JSX.Element }) {
  let panel: HTMLDivElement | undefined;
  // A search hides the tab, and a hidden element forgets how far it was scrolled.
  let scrolledTo = 0;
  createEffect(() => {
    if (panel && !props.hidden) panel.scrollTop = scrolledTo;
  });
  return (
    <div
      ref={panel}
      onScroll={(e) => (scrolledTo = e.currentTarget.scrollTop)}
      id={dialogTabPanelId('settings', props.tab)}
      role="tabpanel"
      aria-labelledby={dialogTabId('settings', props.tab)}
      data-dialog-scroll
      style={{
        'min-height': '0',
        'overflow-y': 'auto',
        padding: '4px',
        display: props.hidden ? 'none' : 'flex',
        'flex-direction': 'column',
        gap: '18px',
      }}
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
  // A search reads the settings of every tab from the page, so all of them are there, hidden.
  const isMounted = (tab: SettingsTab) => activeTab() === tab || search.active();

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
      width="640px"
      zIndex={1100}
      labelledBy={titleId}
      // Fixed height: switching tabs must not resize the dialog under the pointer.
      // The 32px margin keeps the backdrop visible on short windows.
      panelStyle={{
        'max-width': 'calc(100vw - 32px)',
        height: 'min(720px, calc(100vh - 32px))',
        'max-height': 'calc(100vh - 32px)',
        padding: '24px',
        gap: '18px',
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
        <div style={{ flex: '1', display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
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
          <span style={{ 'font-size': '13px', color: theme.fgSubtle }}>
            Customize your workspace. Shortcut:{' '}
            <kbd
              style={{
                background: theme.bgInput,
                border: `1px solid ${theme.border}`,
                'border-radius': 'var(--radius-xs)',
                padding: '1px 6px',
                'font-family': "'JetBrains Mono', monospace",
                color: theme.fgMuted,
              }}
            >
              {mod}+,
            </kbd>
          </span>
        </div>
        <SettingsSearchField search={search} />
        <DialogCloseButton label="Close settings" onClick={() => props.onClose()} />
      </div>

      <DialogTabs
        tabs={SETTINGS_TABS}
        active={activeTab()}
        marked={!search.active()}
        onChange={showTab}
        idPrefix="settings"
        label="Settings tabs"
      />

      {/* Before the panels: the dialog's arrow and page keys scroll the first scroll area. */}
      <Show when={search.active()}>
        <SettingsSearchResults search={search} />
      </Show>

      <Show when={isMounted('general')}>
        <SettingsTabPanel tab="general" hidden={search.active()}>
          <GeneralSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={isMounted('appearance')}>
        <SettingsTabPanel tab="appearance" hidden={search.active()}>
          <AppearanceSettings fonts={fonts()} />
        </SettingsTabPanel>
      </Show>
      <Show when={isMounted('agents')}>
        <SettingsTabPanel tab="agents" hidden={search.active()}>
          <AgentSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={isMounted('ai')}>
        <SettingsTabPanel tab="ai" hidden={search.active()}>
          <AiAssistSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={isMounted('cards')}>
        <SettingsTabPanel tab="cards" hidden={search.active()}>
          <CardsSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={isMounted('experimental')}>
        <SettingsTabPanel tab="experimental" hidden={search.active()}>
          <SettingsSection title="Document workspaces">
            <SettingsCheckboxRow
              label="Document workspaces"
              checked={store.documentWorkspacesEnabled}
              onChange={setDocumentWorkspacesEnabled}
              description="Open Markdown and HTML files as documents, listed under Documents in the sidebar. Select a passage, send the same instruction to one or more agents, each working in the background on its own copy, compare the proposals side by side, and accept one as a single commit."
            />
          </SettingsSection>
        </SettingsTabPanel>
      </Show>
    </Dialog>
  );
}
