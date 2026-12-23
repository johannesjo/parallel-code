import { For, Show } from 'solid-js';
import { defaultPresetForTone, presetsForTone } from '../../lib/look';
import { readDeclaredPresetVars, theme } from '../../lib/theme';
import { detectThemeTone, type CustomTheme } from '../../lib/custom-theme';
import { store, setLightTheme, setDarkTheme } from '../../store/store';
import { CopyIcon, PencilIcon } from '../icons';

export type ThemeSlot = 'light' | 'dark';

/**
 * The app in miniature: the sidebar beside a task with its title, text and a button. It carries
 * the variables of its own theme, so in here every colour is that theme's, not the current one's.
 * Drawn at the size it is shown, on whole pixels, to stay sharp.
 */
function ThemePreview(props: { vars: CustomTheme['vars'] | undefined }) {
  return (
    <Show when={props.vars}>
      {(vars) => (
        <svg class="settings-theme-preview" style={vars()} viewBox="0 0 38 26" aria-hidden="true">
          <g stroke={theme.islandBorder}>
            <rect x="2.5" y="2.5" width="8" height="21" rx="1.5" fill={theme.islandBg} />
            <rect x="13.5" y="2.5" width="22" height="21" rx="1.5" fill={theme.taskPanelBg} />
          </g>
          <path stroke={theme.fg} stroke-width="2" d="M16 7h10" />
          <path stroke={theme.fgMuted} d="M4 6.5h5M4 9.5h3M4 12.5h4M16 11.5h17M16 14.5h13" />
          <rect x="16" y="18" width="7" height="3" rx="1" fill={theme.accent} />
        </svg>
      )}
    </Show>
  );
}

export function PresetThemeCard(props: {
  preset: ReturnType<typeof presetsForTone>[number];
  /** The colours of the preview; without them there is none. */
  vars?: CustomTheme['vars'];
  active: boolean;
  onSelect: () => void;
  onClone: () => void;
}) {
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        class={`settings-theme-card${props.active ? ' active' : ''}`}
        aria-pressed={props.active}
        onClick={() => props.onSelect()}
      >
        <ThemePreview vars={props.vars} />
        <span class="settings-theme-text">
          <span class="settings-theme-title">
            {props.preset.label}{' '}
            <Show when={props.preset.id === defaultPresetForTone(props.preset.tone)}>
              <span class="settings-theme-default">Default</span>
            </Show>
          </span>
          <span class="settings-theme-desc">{props.preset.description}</span>
        </span>
      </button>
      <button
        type="button"
        title="Clone as custom theme"
        onClick={(e) => {
          e.stopPropagation();
          props.onClone();
        }}
        style={{
          position: 'absolute',
          top: '4px',
          right: '4px',
          background: theme.bgElevated,
          border: `1px solid ${theme.border}`,
          'border-radius': 'var(--radius-xs)',
          color: theme.fgMuted,
          cursor: 'pointer',
          'font-size': '11px',
          padding: '2px 6px',
          opacity: '0',
          transition: 'opacity var(--motion-fast) var(--ease-out)',
        }}
        class="preset-clone-btn btn-with-icon"
      >
        <CopyIcon size={12} />
        Clone
      </button>
    </div>
  );
}

function CustomThemeCard(props: {
  customTheme: (typeof store.customThemes)[string];
  vars: CustomTheme['vars'];
  active: boolean;
  onSelect: () => void;
  onEdit: () => void;
}) {
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        class={`settings-theme-card${props.active ? ' active' : ''}`}
        aria-pressed={props.active}
        onClick={() => props.onSelect()}
      >
        <ThemePreview vars={props.vars} />
        <span class="settings-theme-text">
          <span class="settings-theme-title">{props.customTheme.name}</span>
          <span class="settings-theme-desc">{props.customTheme.description || 'Custom theme'}</span>
        </span>
      </button>
      <button
        type="button"
        title="Edit custom theme"
        onClick={(e) => {
          e.stopPropagation();
          props.onEdit();
        }}
        style={{
          position: 'absolute',
          top: '4px',
          right: '4px',
          background: theme.bgElevated,
          border: `1px solid ${theme.border}`,
          'border-radius': 'var(--radius-xs)',
          color: theme.fgMuted,
          cursor: 'pointer',
          'font-size': '11px',
          padding: '2px 6px',
          opacity: '0',
          transition: 'opacity var(--motion-fast) var(--ease-out)',
        }}
        class="preset-clone-btn btn-with-icon"
      >
        <PencilIcon size={12} />
        Edit
      </button>
    </div>
  );
}

export function ThemeGrid(props: {
  slot: ThemeSlot;
  onClonePreset: (presetId: string, label: string) => void;
  onEditCustom: (themeId: string) => void;
}) {
  const presetVars = readDeclaredPresetVars();
  // A custom theme lies over the preset chosen for its slot, which fills in what it leaves out.
  const basePreset = () =>
    props.slot === 'light' ? store.lightThemePreset : store.darkThemePreset;
  return (
    <div
      role="group"
      aria-label={props.slot === 'light' ? 'Light theme' : 'Dark theme'}
      class="settings-theme-grid"
    >
      <For each={presetsForTone(props.slot)}>
        {(preset) => {
          const active = () =>
            props.slot === 'light'
              ? store.lightThemeCustomId === null && store.lightThemePreset === preset.id
              : store.darkThemeCustomId === null && store.darkThemePreset === preset.id;
          return (
            <PresetThemeCard
              preset={preset}
              vars={presetVars.get(preset.id)}
              active={active()}
              onSelect={() => {
                if (props.slot === 'light') {
                  setLightTheme(preset.id, null);
                } else {
                  setDarkTheme(preset.id, null);
                }
              }}
              onClone={() => props.onClonePreset(preset.id, preset.label)}
            />
          );
        }}
      </For>
      <For
        each={Object.values(store.customThemes).filter(
          (customTheme) => detectThemeTone(customTheme.vars) === props.slot,
        )}
      >
        {(customTheme) => {
          const active = () =>
            props.slot === 'light'
              ? store.lightThemeCustomId === customTheme.id
              : store.darkThemeCustomId === customTheme.id;
          return (
            <CustomThemeCard
              customTheme={customTheme}
              vars={{ ...presetVars.get(basePreset()), ...customTheme.vars }}
              active={active()}
              onSelect={() => {
                if (props.slot === 'light') {
                  setLightTheme(store.lightThemePreset, customTheme.id);
                } else {
                  setDarkTheme(store.darkThemePreset, customTheme.id);
                }
              }}
              onEdit={() => props.onEditCustom(customTheme.id)}
            />
          );
        }}
      </For>
    </div>
  );
}
