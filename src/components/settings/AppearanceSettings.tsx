import { For, Show, createSignal } from 'solid-js';
import { themeToCss } from '../../lib/custom-theme';
import type { AppearanceMode } from '../../lib/look';
import { theme, readCssVarsForPreset, sectionLabelStyle } from '../../lib/theme';
import {
  store,
  setAppearanceMode,
  setCanvasOwnershipBadges,
  setFontSmoothing,
  setInactiveColumnOpacity,
  setShowPlans,
  setShowSidebarProgress,
  setShowSidebarTips,
  setShowUsageAsUsed,
  setSidebarNeedsInputFirst,
  setTilesEnabled,
} from '../../store/store';
import { CustomThemeDialog } from '../CustomThemeDialog';
import { PlusIcon } from '../icons';
import {
  SettingsButton,
  SettingsCheckboxRow,
  SettingsChoice,
  SettingsField,
  SettingsGroup,
  SettingsSection,
  type SettingsOption,
} from './settings-ui';
import { ThemeGrid, type ThemeSlot } from './ThemeCards';

const MODES: SettingsOption<AppearanceMode>[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const USAGE_METERS: SettingsOption<'left' | 'used'>[] = [
  { value: 'left', label: 'What is left' },
  { value: 'used', label: 'What is used' },
];

export function AppearanceSettings() {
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

  /** The tones to pick a theme for: both when the system switches between them. */
  const slots = (): ThemeSlot[] =>
    store.appearanceMode === 'system' ? ['dark', 'light'] : [store.appearanceMode];

  return (
    <>
      <SettingsSection
        title="Theme"
        action={
          <div data-setting="Create new" data-setting-keywords="custom own import">
            <SettingsButton onClick={() => openEditDialog(null)}>
              <PlusIcon size={12} />
              Create new
            </SettingsButton>
          </div>
        }
      >
        <SettingsGroup>
          <SettingsChoice
            label="Mode"
            keywords="night"
            value={store.appearanceMode}
            options={MODES}
            onChange={setAppearanceMode}
            description="System follows your computer and uses a theme for each."
          />
        </SettingsGroup>
        <div
          class="settings-choices"
          data-setting="Theme"
          data-setting-keywords="dark light color colour scheme custom"
        >
          <For each={slots()}>
            {(slot) => (
              <>
                <Show when={store.appearanceMode === 'system'}>
                  <div style={{ ...sectionLabelStyle, 'margin-top': '8px' }}>
                    {slot === 'dark' ? 'Dark theme' : 'Light theme'}
                  </div>
                </Show>
                <ThemeGrid
                  slot={slot}
                  onClonePreset={openCloneDialog}
                  onEditCustom={openEditDialog}
                />
              </>
            )}
          </For>
        </div>
      </SettingsSection>
      <SettingsSection title="Sidebar">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Pin actions that need attention to the top"
            keywords="needs you"
            checked={store.sidebarNeedsInputFirst}
            onChange={setSidebarNeedsInputFirst}
            description="Questions, results to review and failed sub-tasks or merges appear directly under New task."
          />
          <SettingsCheckboxRow
            label="Show progress"
            checked={store.showSidebarProgress}
            onChange={setShowSidebarProgress}
            description="How many tasks and tracked pull requests were merged today, once there are any."
          />
          <SettingsCheckboxRow
            label="Show tips"
            checked={store.showSidebarTips}
            onChange={setShowSidebarTips}
            description="Keyboard shortcut hints at the bottom of the sidebar."
          />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Workspace">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Tiles view"
            keywords="side by side columns layout focus board"
            checked={store.tilesEnabled}
            onChange={setTilesEnabled}
            description="Shows open tasks side by side. When off, only Focus and Board remain, and leaving Focus opens the Board."
          />
          <SettingsField
            label="Inactive column opacity"
            keywords="transparency"
            description="Fades the tasks you are not working in, except those that need you. At 100% nothing is dimmed."
          >
            {(id, descriptionId) => (
              <div class="settings-controls">
                <input
                  id={id}
                  aria-describedby={descriptionId}
                  type="range"
                  min="10"
                  max="100"
                  step="5"
                  value={store.inactiveColumnOpacity * 100}
                  onInput={(e) => setInactiveColumnOpacity(Number(e.currentTarget.value) / 100)}
                  style={{ width: '160px', 'accent-color': theme.accent, cursor: 'pointer' }}
                />
                <span class="settings-value">{Math.round(store.inactiveColumnOpacity * 100)}%</span>
              </div>
            )}
          </SettingsField>
          <SettingsCheckboxRow
            label="Show plans"
            checked={store.showPlans}
            onChange={setShowPlans}
            description="Adds a Review plan button to a task's Notes when it has a plan file."
          />
          <SettingsCheckboxRow
            label="Show ownership badges on canvases"
            checked={store.canvasOwnershipBadges}
            onChange={setCanvasOwnershipBadges}
            description="Marks nodes you edited on mind maps and reasoning graphs. Agents leave those alone until you release them."
          />
          <SettingsCheckboxRow
            label="Font smoothing"
            keywords="antialiasing"
            checked={store.fontSmoothing}
            onChange={setFontSmoothing}
            description="Draws text with smoother, slightly thinner letters."
          />
          <SettingsChoice
            label="Usage meters show"
            keywords="quota"
            value={store.showUsageAsUsed ? 'used' : 'left'}
            options={USAGE_METERS}
            onChange={(shown) => setShowUsageAsUsed(shown === 'used')}
            description="For your agents' plan limits, in the bar at the bottom of the window."
          />
        </SettingsGroup>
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
