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

function SettingsTabPanel(props: { tab: SettingsTab; children: JSX.Element }) {
  return (
    <div
      id={dialogTabPanelId('settings', props.tab)}
      role="tabpanel"
      aria-labelledby={dialogTabId('settings', props.tab)}
      data-dialog-scroll
      style={{
        'min-height': '0',
        'overflow-y': 'auto',
        padding: '4px',
        display: 'flex',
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
          'justify-content': 'space-between',
        }}
      >
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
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
        <DialogCloseButton label="Close settings" onClick={() => props.onClose()} />
      </div>

      <DialogTabs
        tabs={SETTINGS_TABS}
        active={activeTab()}
        onChange={setActiveTab}
        idPrefix="settings"
        label="Settings tabs"
      />

      <Show when={activeTab() === 'general'}>
        <SettingsTabPanel tab="general">
          <GeneralSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={activeTab() === 'appearance'}>
        <SettingsTabPanel tab="appearance">
          <AppearanceSettings fonts={fonts()} />
        </SettingsTabPanel>
      </Show>
      <Show when={activeTab() === 'agents'}>
        <SettingsTabPanel tab="agents">
          <AgentSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={activeTab() === 'ai'}>
        <SettingsTabPanel tab="ai">
          <AiAssistSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={activeTab() === 'cards'}>
        <SettingsTabPanel tab="cards">
          <CardsSettings />
        </SettingsTabPanel>
      </Show>
      <Show when={activeTab() === 'experimental'}>
        <SettingsTabPanel tab="experimental">
          <SettingsSection title="Document workspaces">
            <SettingsCheckboxRow
              label="Document workspaces"
              checked={store.documentWorkspacesEnabled}
              onChange={setDocumentWorkspacesEnabled}
              description="Open Markdown and HTML files as documents, listed under Documents in the sidebar. Select a passage, send the same instruction to one or more agents running headlessly in isolated worktrees, compare the proposals side by side, and accept one as a single readable commit."
            />
          </SettingsSection>
        </SettingsTabPanel>
      </Show>
    </Dialog>
  );
}
