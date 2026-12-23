import { For, Show, createSignal, createUniqueId } from 'solid-js';
import { CustomThemeDialog } from '../CustomThemeDialog';
import { getTerminalFontFamily, LIGATURE_FONTS } from '../../lib/fonts';
import type { AppearanceMode } from '../../lib/look';
import { theme, readCssVarsForPreset, sectionLabelStyle } from '../../lib/theme';
import { themeToCss } from '../../lib/custom-theme';
import {
  store,
  setTerminalFont,
  setTerminalScreenReaderMode,
  setShowPlans,
  setShowPromptInput,
  setShowSidebarTips,
  setShowSidebarProgress,
  setShowUsageAsUsed,
  setSidebarNeedsInputFirst,
  setFontSmoothing,
  setInactiveColumnOpacity,
  setAppearanceMode,
  setCanvasOwnershipBadges,
} from '../../store/store';
import { shortcutHint } from '../../store/keybindings';
import { PlusIcon } from '../icons';
import { SettingsCard, SettingsCheckboxRow, SettingsSection } from './settings-ui';
import { ThemeGrid, type ThemeSlot } from './ThemeCards';

export function AppearanceSettings(props: { fonts: string[] }) {
  const opacityLabelId = createUniqueId();
  const fontLabelId = createUniqueId();
  const [customThemeDialogOpen, setCustomThemeDialogOpen] = createSignal(false);
  const [editingThemeId, setEditingThemeId] = createSignal<string | null>(null);
  const [cloneCss, setCloneCss] = createSignal<string | undefined>(undefined);

  function openCloneDialog(presetId: string, label: string) {
    const vars = readCssVarsForPreset(presetId);
    const bg = vars['--task-panel-bg'] ?? '#000000';
    setCloneCss(themeToCss(`${label} (copy)`, '', bg, vars));
    setEditingThemeId(null);
    setCustomThemeDialogOpen(true);
  }

  function openEditDialog(themeId: string | null) {
    setCloneCss(undefined);
    setEditingThemeId(themeId);
    setCustomThemeDialogOpen(true);
  }

  return (
    <>
      <SettingsSection title="Mode">
        <div
          role="group"
          aria-label="Mode"
          data-setting="Mode"
          data-setting-keywords="theme night"
          style={{
            display: 'flex',
            gap: '4px',
            background: theme.bgInput,
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-md)',
            padding: '4px',
          }}
        >
          <For each={['light', 'dark', 'system'] as AppearanceMode[]}>
            {(mode) => (
              <button
                type="button"
                aria-pressed={store.appearanceMode === mode}
                style={{
                  flex: '1',
                  padding: '6px',
                  'border-radius': 'var(--radius-sm)',
                  border: 'none',
                  background:
                    store.appearanceMode === mode
                      ? `var(--control-on-bg, ${theme.bgElevated})`
                      : 'transparent',
                  color: store.appearanceMode === mode ? theme.fg : theme.fgMuted,
                  cursor: 'pointer',
                  'font-size': '13px',
                  'font-weight': store.appearanceMode === mode ? '600' : '400',
                  transition:
                    'background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out)',
                }}
                onClick={() => setAppearanceMode(mode)}
              >
                {mode === 'light' ? 'Light' : mode === 'dark' ? 'Dark' : 'System'}
              </button>
            )}
          </For>
        </div>
      </SettingsSection>

      <div
        data-setting="Themes"
        data-setting-keywords="dark light color colour scheme custom own new import"
        style={{ display: 'flex', 'flex-direction': 'column', gap: '18px' }}
      >
        {/* Theme section header with Create new button */}
        <div
          style={{
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'space-between',
          }}
        >
          <div style={{ ...sectionLabelStyle, 'font-weight': '600' }}>Themes</div>
          <button
            type="button"
            class="btn-with-icon"
            onClick={() => openEditDialog(null)}
            style={{
              background: 'transparent',
              border: `1px solid ${theme.border}`,
              color: theme.fg,
              cursor: 'pointer',
              'font-size': '12px',
              padding: '4px 12px',
              'border-radius': 'var(--radius-sm)',
            }}
          >
            <PlusIcon size={12} />
            Create new
          </button>
        </div>

        {/* Single mode (Light or Dark): built-ins + matching custom themes in one grid */}
        <Show when={store.appearanceMode !== 'system'}>
          <ThemeGrid
            slot={store.appearanceMode as ThemeSlot}
            onClonePreset={openCloneDialog}
            onEditCustom={openEditDialog}
          />
        </Show>

        {/* System mode: dual grids, each with built-ins + tone-matching custom themes */}
        <Show when={store.appearanceMode === 'system'}>
          <For each={['dark', 'light'] as const}>
            {(slot) => (
              <SettingsSection title={slot === 'dark' ? 'Dark theme' : 'Light theme'}>
                <ThemeGrid
                  slot={slot}
                  onClonePreset={openCloneDialog}
                  onEditCustom={openEditDialog}
                />
              </SettingsSection>
            )}
          </For>
        </Show>
      </div>
      <SettingsSection title="Display">
        <SettingsCheckboxRow
          label="Show plans"
          checked={store.showPlans}
          onChange={setShowPlans}
          description="Show a Review plan button in Notes when a plan file is available"
        />
        <SettingsCheckboxRow
          label="Pin actions that need attention to the top of the sidebar"
          keywords="needs you"
          checked={store.sidebarNeedsInputFirst}
          onChange={setSidebarNeedsInputFirst}
          description="Questions, results to review, and failed sub-tasks or merges appear directly under New task"
        />
        <SettingsCheckboxRow
          label="Show progress section in sidebar"
          checked={store.showSidebarProgress}
          onChange={setShowSidebarProgress}
          description="How many tasks and pull requests were merged today. Hidden until there is one"
        />
        <SettingsCheckboxRow
          label="Show tips section in sidebar"
          checked={store.showSidebarTips}
          onChange={setShowSidebarTips}
          description="Keyboard shortcut hints at the bottom of the sidebar"
        />
        <SettingsCheckboxRow
          label="Show usage as used"
          keywords="quota"
          checked={store.showUsageAsUsed}
          onChange={setShowUsageAsUsed}
          description="Usage meters show how much of your plan’s limit you have used, not how much is left"
        />
        <SettingsCheckboxRow
          label="Show ownership badges on canvases"
          checked={store.canvasOwnershipBadges}
          onChange={setCanvasOwnershipBadges}
          description="Mark nodes you edited on mind maps and reasoning graphs; agents leave those alone until you release them"
        />
        <SettingsCheckboxRow
          label="Font smoothing"
          keywords="antialiasing"
          checked={store.fontSmoothing}
          onChange={setFontSmoothing}
          description="Draw text with smoother, slightly thinner letters"
          align="flex-start"
        />
        <SettingsCard gap="8px" setting="Inactive column opacity" keywords="transparency">
          <div
            style={{
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
            }}
          >
            <span id={opacityLabelId} style={{ 'font-size': '14px', color: theme.fg }}>
              Inactive column opacity
            </span>
            <span
              style={{
                'font-size': '13px',
                color: theme.fgMuted,
                'font-family': "'JetBrains Mono', monospace",
                'min-width': '36px',
                'text-align': 'right',
              }}
            >
              {Math.round(store.inactiveColumnOpacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            aria-labelledby={opacityLabelId}
            min="10"
            max="100"
            step="5"
            value={store.inactiveColumnOpacity * 100}
            onInput={(e) => setInactiveColumnOpacity(Number(e.currentTarget.value) / 100)}
            style={{
              width: '100%',
              'accent-color': theme.accent,
              cursor: 'pointer',
            }}
          />
          <div
            style={{
              display: 'flex',
              'justify-content': 'space-between',
              'font-size': '11px',
              color: theme.fgSubtle,
            }}
          >
            <span>More dimmed</span>
            <span>No dimming</span>
          </div>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Terminal">
        <SettingsCheckboxRow
          label="Show prompt input box below terminal"
          checked={store.showPromptInput}
          onChange={setShowPromptInput}
          description="When off, the terminal fills the panel, and you type straight into it when you open the task"
        />
        <div
          data-setting="Terminal font"
          data-setting-keywords="typeface bigger smaller"
          style={{ display: 'flex', 'flex-direction': 'column', gap: '10px' }}
        >
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '2px' }}>
            <span id={fontLabelId} style={{ 'font-size': '14px', color: theme.fg }}>
              Terminal font
            </span>
            <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
              To change the text size, zoom the app in{shortcutHint('app.zoom-in')} or out
              {shortcutHint('app.zoom-out')}.
            </span>
          </div>
          <div role="group" aria-labelledby={fontLabelId} class="settings-font-grid">
            <For each={props.fonts}>
              {(font) => (
                <button
                  type="button"
                  class={`settings-font-card${store.terminalFont === font ? ' active' : ''}`}
                  aria-pressed={store.terminalFont === font}
                  onClick={() => setTerminalFont(font)}
                >
                  <span class="settings-font-name">{font}</span>
                  <span
                    class="settings-font-preview"
                    style={{ 'font-family': getTerminalFontFamily(font) }}
                  >
                    AaBb 0Oo1Il →
                  </span>
                </button>
              )}
            </For>
          </div>
          <Show when={LIGATURE_FONTS.has(store.terminalFont)}>
            <span style={{ 'font-size': '12px', color: theme.fgSubtle }}>
              The terminal shows this font without its ligatures (joined characters), to stay fast.
            </span>
          </Show>
        </div>
        <SettingsCheckboxRow
          label="Terminal screen reader mode"
          keywords="accessibility"
          checked={store.terminalScreenReaderMode}
          onChange={setTerminalScreenReaderMode}
          description="Lets a screen reader read what the terminal shows. The terminal may get slower."
          align="flex-start"
        />
      </SettingsSection>
      <CustomThemeDialog
        open={customThemeDialogOpen()}
        editId={editingThemeId()}
        initialCss={cloneCss()}
        onClose={() => setCustomThemeDialogOpen(false)}
      />
    </>
  );
}
