import { createSignal, createEffect, Show, For, createUniqueId, on, createMemo } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';
import { DialogFooter } from './DialogFooter';
import { errMessage } from '../lib/log';
import { theme, sectionLabelStyle } from '../lib/theme';
import {
  generateThemePrompt,
  parseThemeCss,
  checkThemeContrast,
  themeToCss,
  detectThemeTone,
} from '../lib/custom-theme';
import type { CustomTheme, ContrastWarning } from '../lib/custom-theme';
import {
  store,
  saveCustomTheme,
  deleteCustomTheme,
  setDarkTheme,
  setLightTheme,
} from '../store/store';
import { osIsDark } from '../lib/os-appearance';
import { CheckIcon, CopyIcon, TrashIcon } from './icons';

interface CustomThemeDialogProps {
  open: boolean;
  /** When set, we're editing an existing custom theme */
  editId?: string | null;
  /** Pre-filled CSS (e.g. from a cloned built-in preset) */
  initialCss?: string;
  onClose: () => void;
}

function buildCssForEdit(t: CustomTheme): string {
  return themeToCss(t.name, t.description, t.terminalBackground, t.vars);
}

export function CustomThemeDialog(props: CustomThemeDialogProps) {
  const titleId = createUniqueId();
  const [saving, setSaving] = createSignal(false);
  const [css, setCss] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [warnings, setWarnings] = createSignal<ContrastWarning[]>([]);
  const [copied, setCopied] = createSignal(false);
  const [showPrompt, setShowPrompt] = createSignal(false);
  let openedWith = '';

  // Apply immediately only when the detected tone matches the active appearance.
  const saveLabel = createMemo(() => {
    if (props.editId) return 'Update theme';
    const result = parsed();
    if (!result) return 'Save & apply';
    const tone = detectThemeTone(result.vars);
    const currentSlot =
      store.appearanceMode === 'system' ? (osIsDark() ? 'dark' : 'light') : store.appearanceMode;
    return tone === currentSlot ? 'Save & apply' : `Save as ${tone} theme`;
  });

  // Reset state when dialog opens/closes or switches edit target
  createEffect(
    on(
      () => [props.open, props.editId, props.initialCss] as const,
      ([open, editId, initialCss]) => {
        if (!open) return;
        setError(null);
        setSaveError(null);
        setCopied(false);
        setShowPrompt(false);
        if (editId && store.customThemes[editId]) {
          setCss(buildCssForEdit(store.customThemes[editId]));
        } else if (initialCss) {
          setCss(initialCss);
        } else {
          setCss('');
        }
        openedWith = css();
      },
    ),
  );

  // Live validation + contrast check
  createEffect(() => {
    const text = css().trim();
    if (!text) {
      setError(null);
      setWarnings([]);
      return;
    }
    try {
      const parsed = parseThemeCss(text);
      setError(null);
      setWarnings(checkThemeContrast(parsed.vars));
    } catch (e) {
      setError(errMessage(e));
      setWarnings([]);
    }
  });

  function parsed() {
    try {
      return parseThemeCss(css().trim());
    } catch {
      return null;
    }
  }

  async function handleSave() {
    if (saving()) return;
    const result = parsed();
    if (!result) return;
    setSaving(true);
    const id = props.editId ?? crypto.randomUUID();
    const newTheme: CustomTheme = { id, ...result };
    setSaveError(null);
    try {
      await saveCustomTheme(newTheme);
    } catch (e) {
      setSaving(false);
      setSaveError(`Failed to save theme: ${errMessage(e)}`);
      return;
    }
    const newTone = detectThemeTone(result.vars);
    if (!props.editId) {
      // On create: assign to the slot matching the theme's detected tone.
      if (newTone === 'light') {
        setLightTheme(store.lightThemePreset, id);
      } else {
        setDarkTheme(store.darkThemePreset, id);
      }
    } else {
      // On edit: if the theme is referenced by a slot and its tone changed,
      // move the slot reference so the card stays visible in the correct grid.
      const inDark = store.darkThemeCustomId === id;
      const inLight = store.lightThemeCustomId === id;
      if (inDark && newTone === 'light') {
        setDarkTheme(store.darkThemePreset, null);
        setLightTheme(store.lightThemePreset, id);
      } else if (inLight && newTone === 'dark') {
        setLightTheme(store.lightThemePreset, null);
        setDarkTheme(store.darkThemePreset, id);
      }
    }
    setSaving(false);
    props.onClose();
  }

  function handleCopyPrompt() {
    const currentCss = css().trim();
    const prompt = generateThemePrompt(currentCss || undefined);
    void navigator.clipboard.writeText(prompt).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  const isValid = () => css().trim().length > 0 && parsed() !== null;

  return (
    <Dialog
      open={props.open}
      onClose={() => !saving() && props.onClose()}
      closeOnBackdrop={css() === openedWith}
      width="560px"
      labelledBy={titleId}
      panelStyle={{ 'max-width': 'calc(100vw - 32px)', padding: '24px', gap: '16px' }}
    >
      <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}>
        <h2
          id={titleId}
          style={{ margin: '0', 'font-size': '17px', color: theme.fg, 'font-weight': '600' }}
        >
          {props.editId ? 'Edit theme' : 'New custom theme'}
        </h2>
        <DialogCloseButton label="Close" disabled={saving()} onClick={() => props.onClose()} />
      </div>

      {/* AI prompt section */}
      <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
        <div
          style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between' }}
        >
          <span style={sectionLabelStyle}>AI prompt</span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              class="btn-secondary"
              type="button"
              onClick={() => setShowPrompt((v) => !v)}
              style={{
                background: 'transparent',
                border: `1px solid ${theme.border}`,
                color: theme.fgMuted,
                cursor: 'pointer',
                'font-size': '12px',
                padding: '3px 10px',
                'border-radius': 'var(--radius-xs)',
              }}
            >
              {showPrompt() ? 'Hide' : 'Show'} prompt
            </button>
            <button
              class="btn-with-icon"
              type="button"
              onClick={handleCopyPrompt}
              style={{
                background: copied() ? theme.success : theme.bgInput,
                border: `1px solid ${copied() ? theme.success : theme.border}`,
                color: copied() ? theme.accentText : theme.fg,
                cursor: 'pointer',
                'font-size': '12px',
                padding: '3px 10px',
                'border-radius': 'var(--radius-xs)',
                transition:
                  'background var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out)',
              }}
            >
              {copied() ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              {copied() ? 'Copied!' : 'Copy prompt'}
            </button>
          </div>
        </div>
        <Show when={showPrompt()}>
          <textarea
            readonly
            value={generateThemePrompt()}
            style={{
              width: '100%',
              height: '120px',
              background: theme.bgInput,
              border: `1px solid ${theme.border}`,
              color: theme.fgMuted,
              'font-family': "'JetBrains Mono', monospace",
              'font-size': '11px',
              padding: '8px',
              'border-radius': 'var(--radius-sm)',
              resize: 'vertical',
              'box-sizing': 'border-box',
            }}
          />
        </Show>
        <p
          style={{ margin: '0', 'font-size': '12px', color: theme.fgSubtle, 'line-height': '1.5' }}
        >
          Copy the prompt above and paste it into Claude Code (or any AI). The AI will ask about
          your preferences and generate a CSS theme. Paste the result below.
        </p>
      </div>

      {/* CSS paste area */}
      <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
        <span style={sectionLabelStyle}>Theme CSS</span>
        <textarea
          disabled={saving()}
          aria-label="Theme CSS"
          value={css()}
          onInput={(e) => setCss(e.currentTarget.value)}
          placeholder={
            '/*\n  name: My Theme\n  terminalBackground: #1a1a2e\n*/\n\n:root {\n  --bg: #0f0e17;\n  --fg: #fffffe;\n}'
          }
          spellcheck={false}
          style={{
            width: '100%',
            height: '200px',
            background: theme.bgInput,
            border: `1px solid ${error() ? theme.error : warnings().length > 0 ? theme.warning : isValid() ? theme.success : theme.border}`,
            color: theme.fg,
            'font-family': "'JetBrains Mono', monospace",
            'font-size': '12px',
            padding: '10px',
            'border-radius': 'var(--radius-sm)',
            resize: 'vertical',
            'box-sizing': 'border-box',
            outline: 'none',
            transition: 'border-color var(--motion-fast) var(--ease-out)',
          }}
        />
        {/* Reserve validation space so typing never moves the footer. */}
        <div
          style={{ height: '100px', overflow: 'auto' }}
          tabIndex={0}
          role="region"
          aria-label="Theme validation"
        >
          <Show when={error()}>
            <p
              style={{ margin: '0', 'font-size': '12px', color: theme.error, 'line-height': '1.5' }}
            >
              {error()}
            </p>
          </Show>
          <Show when={parsed()} keyed>
            {(p) => (
              <p
                style={{
                  margin: '0',
                  'font-size': '12px',
                  color: warnings().length > 0 ? theme.warning : theme.success,
                }}
              >
                Theme is valid — {Object.keys(p.vars).length} variable(s) defined.
                {warnings().length > 0 ? ` ${warnings().length} contrast warning(s).` : ''}
              </p>
            )}
          </Show>
          <Show when={warnings().length > 0}>
            <div
              style={{
                display: 'flex',
                'flex-direction': 'column',
                gap: '4px',
                padding: '8px 10px',
                background: `color-mix(in srgb, ${theme.warning} 8%, transparent)`,
                border: `1px solid var(--tint-border, color-mix(in srgb, ${theme.warning} 25%, transparent))`,
                'border-radius': 'var(--radius-sm)',
              }}
            >
              <span style={{ 'font-size': '11px', 'font-weight': '600', color: theme.warning }}>
                Contrast warnings (theme will still save)
              </span>
              <For each={warnings()}>
                {(w) => (
                  <span
                    style={{
                      'font-size': '11px',
                      color: theme.fgMuted,
                      'font-family': "'JetBrains Mono', monospace",
                    }}
                  >
                    {w.fgVar} on {w.bgVar}: {w.ratio.toFixed(2)}:1 (need {w.required}:1)
                  </span>
                )}
              </For>
            </div>
          </Show>
        </div>
      </div>

      <DialogFooter
        error={saveError()}
        style={{ 'margin-top': '4px' }}
        start={
          <Show when={props.editId}>
            {(editId) => (
              <button
                class="btn-with-icon"
                type="button"
                disabled={saving()}
                onClick={async () => {
                  try {
                    await deleteCustomTheme(editId());
                    props.onClose();
                  } catch (e) {
                    setSaveError(`Failed to delete theme: ${errMessage(e)}`);
                  }
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: theme.error,
                  cursor: 'pointer',
                  'font-size': '13px',
                  padding: '7px 0',
                }}
              >
                <TrashIcon size={14} />
                Delete theme
              </button>
            )}
          </Show>
        }
      >
        <button
          type="button"
          class="btn-secondary"
          disabled={saving()}
          onClick={() => props.onClose()}
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn-primary"
          style={{ 'min-width': '180px' }}
          onClick={handleSave}
          disabled={saving() || !isValid()}
          title={isValid() ? undefined : 'Paste valid theme CSS to save'}
        >
          {saving() ? 'Saving…' : saveLabel()}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
