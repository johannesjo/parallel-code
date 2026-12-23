import { For, Show, createEffect, createUniqueId, type JSX } from 'solid-js';
import { theme } from '../../lib/theme';
import { ToggleButton, ToggleGroup } from '../ToggleGroup';
import './settings.css';

/** Base look of text inputs, selects and textareas in Settings. */
export const settingsFieldStyle = {
  background: theme.taskPanelBg,
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-sm)',
  padding: '6px 10px',
  color: theme.fg,
  'font-family': 'inherit',
  'font-size': '13px',
};

const monoFieldStyle = {
  ...settingsFieldStyle,
  'font-family': "'JetBrains Mono', monospace",
};

/** A titled part of a settings page; rows go in a SettingsGroup inside it. */
export function SettingsSection(props: {
  title: string;
  /** What the whole section is about, when its rows can't say it themselves. */
  description?: JSX.Element;
  /** Routine action at the end of the title line, such as Create new. */
  action?: JSX.Element;
  children: JSX.Element;
}) {
  const id = createUniqueId();
  return (
    <section class="settings-section" aria-labelledby={id} data-settings-section={props.title}>
      <div class="settings-section-head">
        <h3 id={id}>{props.title}</h3>
        {props.action}
      </div>
      <p class="settings-note">{props.description}</p>
      {props.children}
    </section>
  );
}

/** The box around a section's rows, which it separates with lines. */
export function SettingsGroup(props: { children: JSX.Element }) {
  return <div class="settings-group settings-rows">{props.children}</div>;
}

/** Small print about a section, above or below its rows. */
export function SettingsNote(props: { children: JSX.Element }) {
  return <p class="settings-note">{props.children}</p>;
}

/** Every row is a setting the search finds, by its label and all the text it shows. */
interface RowProps {
  label: string;
  description?: JSX.Element;
  /** What people may search for that no text of the row says. */
  keywords?: string;
  disabled?: boolean;
}

interface RowError {
  /**
   * Takes the description's place, so a failure never moves the rows below.
   * Pass null while there is none: the live region has to exist beforehand.
   */
  error?: string | null;
}

function RowText(
  props: RowProps & RowError & { for?: string; labelId?: string; descriptionId?: string },
) {
  return (
    <span class="settings-row-text">
      <Show
        when={props.for}
        fallback={
          <span id={props.labelId} class="settings-row-label">
            {props.label}
          </span>
        }
      >
        <label for={props.for} class="settings-row-label">
          {props.label}
        </label>
      </Show>
      <span class="settings-row-note">
        <span
          id={props.descriptionId}
          class="settings-row-description"
          data-replaced={props.error ? '' : undefined}
        >
          {props.description}
        </span>
        <Show when={props.error !== undefined}>
          <span role="alert" class="settings-row-error">
            {props.error}
          </span>
        </Show>
      </span>
    </span>
  );
}

/** What a setting is on the left, its buttons or other controls on the right. */
export function SettingsRow(props: RowProps & RowError & { children: JSX.Element }) {
  return (
    <div
      class="settings-row"
      data-setting={props.label}
      data-setting-keywords={props.keywords}
      data-disabled={props.disabled ? '' : undefined}
    >
      <RowText label={props.label} description={props.description} error={props.error} />
      {props.children}
    </div>
  );
}

/** A row for one form field, which takes the ids of itself and of the text describing it. */
export function SettingsField(
  props: RowProps & {
    /** Puts the field below its text, for one that needs the full width. */
    stacked?: boolean;
    children: (id: string, descriptionId: string) => JSX.Element;
  },
) {
  const id = createUniqueId();
  const descriptionId = `${id}-description`;
  return (
    <div
      class="settings-row"
      data-setting={props.label}
      data-setting-keywords={props.keywords}
      data-stacked={props.stacked ? '' : undefined}
      data-disabled={props.disabled ? '' : undefined}
    >
      <RowText
        for={id}
        descriptionId={descriptionId}
        label={props.label}
        description={props.description}
      />
      {props.children(id, descriptionId)}
    </div>
  );
}

export function SettingsCheckboxRow(
  props: RowProps & RowError & { checked: boolean; onChange: (checked: boolean) => void },
) {
  const id = createUniqueId();
  return (
    <label
      class="settings-row"
      data-setting={props.label}
      data-setting-keywords={props.keywords}
      data-disabled={props.disabled ? '' : undefined}
    >
      <RowText
        labelId={`${id}-label`}
        descriptionId={`${id}-description`}
        label={props.label}
        description={props.description}
        error={props.error}
      />
      <input
        type="checkbox"
        // The whole row is the label, so the name would otherwise be all of its text.
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => {
          props.onChange(e.currentTarget.checked);
          e.currentTarget.checked = props.checked;
        }}
        style={{ 'accent-color': theme.accent, cursor: 'inherit' }}
      />
    </label>
  );
}

export interface SettingsOption<T extends string = string> {
  value: T;
  label: string;
}

/** The options of a model table, such as the ones for task names or cards. */
export function modelOptions(choices: Record<string, { label: string }>): SettingsOption[] {
  return Object.entries(choices).map(([value, choice]) => ({ value, label: choice.label }));
}

export function SettingsSelect(
  props: RowProps & {
    value: string;
    options: readonly SettingsOption[];
    onChange: (value: string) => void;
  },
) {
  let select: HTMLSelectElement | undefined;
  // Also when the options change: they can load after the value is known, and
  // the browser shows the first one until told otherwise.
  createEffect(() => {
    if (props.options.length > 0 && select) select.value = props.value;
  });
  return (
    <SettingsField
      label={props.label}
      description={props.description}
      keywords={props.keywords}
      disabled={props.disabled}
    >
      {(id, descriptionId) => (
        <select
          ref={select}
          id={id}
          aria-describedby={descriptionId}
          class="settings-select"
          disabled={props.disabled}
          onChange={(e) => props.onChange(e.currentTarget.value)}
          style={{ ...settingsFieldStyle, cursor: props.disabled ? 'default' : 'pointer' }}
        >
          <For each={props.options}>
            {(option) => <option value={option.value}>{option.label}</option>}
          </For>
        </select>
      )}
    </SettingsField>
  );
}

/** Two or three choices side by side, all visible without opening a menu. */
export function SettingsChoice<T extends string>(
  props: Omit<RowProps, 'disabled'> & {
    value: T;
    options: readonly SettingsOption<T>[];
    onChange: (value: T) => void;
  },
) {
  return (
    <SettingsRow label={props.label} description={props.description} keywords={props.keywords}>
      <ToggleGroup label={props.label}>
        <For each={props.options}>
          {(option) => (
            <ToggleButton
              title={option.label}
              pressed={props.value === option.value}
              onClick={() => props.onChange(option.value)}
            >
              {option.label}
            </ToggleButton>
          )}
        </For>
      </ToggleGroup>
    </SettingsRow>
  );
}

export function SettingsNumber(
  props: RowProps & {
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (value: number) => void;
  },
) {
  return (
    <SettingsField
      label={props.label}
      description={props.description}
      keywords={props.keywords}
      disabled={props.disabled}
    >
      {(id, descriptionId) => (
        <input
          id={id}
          aria-describedby={descriptionId}
          type="number"
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          value={props.value}
          disabled={props.disabled}
          // Too small a value waits until the field is left: raising the "1" of
          // "120" to the minimum would rewrite it under the cursor. Too large a
          // one can only grow, so it becomes the maximum at once.
          onInput={(e) => {
            const value = e.currentTarget.valueAsNumber;
            if (value >= props.min) props.onChange(Math.min(value, props.max));
          }}
          onChange={(e) => {
            const value = e.currentTarget.valueAsNumber;
            if (value < props.min) props.onChange(props.min);
            e.currentTarget.value = String(props.value);
          }}
          style={{ ...monoFieldStyle, width: '80px', 'text-align': 'right' }}
        />
      )}
    </SettingsField>
  );
}

/** A path, command or key: monospace, saved as it is typed. */
export function SettingsText(
  props: RowProps & {
    /** Left out for a secret, which is never shown again. */
    value?: string;
    type?: 'text' | 'password';
    placeholder?: string;
    onInput: (value: string) => void;
  },
) {
  return (
    <SettingsField
      label={props.label}
      description={props.description}
      keywords={props.keywords}
      disabled={props.disabled}
    >
      {(id, descriptionId) => (
        <input
          id={id}
          aria-describedby={descriptionId}
          type={props.type ?? 'text'}
          class="settings-text"
          value={props.value ?? ''}
          disabled={props.disabled}
          placeholder={props.placeholder}
          spellcheck={false}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          style={monoFieldStyle}
        />
      )}
    </SettingsField>
  );
}

/** Neutral button for a settings row or section title; children may start with an icon. */
export function SettingsButton(props: {
  type?: 'button' | 'submit';
  disabled?: boolean;
  onClick?: () => void;
  /** Shown instead of the children while busy; the button is as wide as the wider one. */
  busyLabel?: string;
  busy?: boolean;
  children: JSX.Element;
}) {
  return (
    <button
      type={props.type ?? 'button'}
      class="btn-secondary btn-with-icon settings-button"
      disabled={props.disabled}
      onClick={() => props.onClick?.()}
    >
      <Show when={props.busyLabel} fallback={props.children}>
        <span class="settings-button-labels">
          <span data-hidden={props.busy ? '' : undefined}>{props.children}</span>
          <span data-hidden={props.busy ? undefined : ''}>{props.busyLabel}</span>
        </span>
      </Show>
    </button>
  );
}
