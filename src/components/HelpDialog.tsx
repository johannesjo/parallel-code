import { For, Show, createSignal, createUniqueId, onCleanup, createEffect } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';
import { confirm as appConfirm } from '../lib/dialog';
import { theme } from '../lib/theme';
import { isMac } from '../lib/platform';
import { PRESETS, formatKeyCombo } from '../lib/keybindings';
import type { KeyBinding, Modifiers } from '../lib/keybindings';
import { store } from '../store/store';
import {
  allBindings,
  selectPreset,
  setUserOverride,
  clearUserOverride,
  resetAllBindings,
  checkConflict,
} from '../store/keybindings';
import { UndoIcon } from './icons';

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Its shortcuts work from every dialog, so it opens above them all, and under a notice. */
const LAYER = 1900;

function escapeSequenceName(seq: string): string {
  if (seq === '\x1b[H') return 'Home';
  if (seq === '\x1b[F') return 'End';
  if (seq === '\x1b\r') return 'Alt+Enter';
  if (seq === '\x15') return 'Ctrl+U';
  if (seq === '\x1bb') return 'Word Left';
  if (seq === '\x1bf') return 'Word Right';
  return seq;
}

function isOverridden(bindingId: string): boolean {
  const presetOverrides = store.keybindingOverridesByPreset[store.keybindingPreset];
  return !!presetOverrides && Object.prototype.hasOwnProperty.call(presetOverrides, bindingId);
}

/** Section display order */
const CATEGORY_ORDER = ['Navigation', 'Tasks', 'App', 'Clipboard', 'Editing'];

function groupByCategory(bindings: KeyBinding[]): { category: string; bindings: KeyBinding[] }[] {
  const map = new Map<string, KeyBinding[]>();
  for (const b of bindings) {
    const list = map.get(b.category);
    if (list) {
      list.push(b);
    } else {
      map.set(b.category, [b]);
    }
  }
  const groups: { category: string; bindings: KeyBinding[] }[] = [];
  for (const cat of CATEGORY_ORDER) {
    const list = map.get(cat);
    if (list) groups.push({ category: cat, bindings: list });
  }
  // Include any categories not in the predefined order
  for (const [cat, list] of map) {
    if (!CATEGORY_ORDER.includes(cat)) {
      groups.push({ category: cat, bindings: list });
    }
  }
  return groups;
}

interface ConflictInfo {
  editingId: string;
  conflicting: KeyBinding;
  proposedKey: string;
  proposedModifiers: Modifiers;
}

export function HelpDialog(props: HelpDialogProps) {
  const titleId = createUniqueId();
  const [recordingId, setRecordingId] = createSignal<string | null>(null);
  const [conflictInfo, setConflictInfo] = createSignal<ConflictInfo | null>(null);

  // Clear recording state when dialog closes
  createEffect(() => {
    if (!props.open) {
      setRecordingId(null);
      setConflictInfo(null);
    }
  });

  // Global keydown listener for recording mode
  createEffect(() => {
    const rid = recordingId();
    if (!rid) return;

    const handler = (e: KeyboardEvent) => {
      // Ignore key repeat so holding a key doesn't spam rebinds
      if (e.repeat) return;
      // The question about keys already in use is answered with these; others are a new try.
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (conflictInfo() && plain && ['Tab', 'Enter', ' '].includes(e.key)) return;

      e.preventDefault();
      e.stopPropagation();

      // Escape cancels recording
      if (e.key === 'Escape') {
        setRecordingId(null);
        setConflictInfo(null);
        return;
      }

      // Ignore bare modifier keys
      if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;

      const modifiers: Modifiers = {};
      if (isMac) {
        if (e.metaKey && !e.ctrlKey) modifiers.cmdOrCtrl = true;
        if (e.ctrlKey && !e.metaKey) modifiers.ctrl = true;
        if (e.ctrlKey && e.metaKey) {
          modifiers.cmdOrCtrl = true;
          modifiers.ctrl = true;
        }
      } else {
        if (e.ctrlKey) modifiers.cmdOrCtrl = true;
        if (e.metaKey) modifiers.meta = true;
      }
      if (e.altKey) modifiers.alt = true;
      if (e.shiftKey) modifiers.shift = true;

      const proposed = { key: e.key, modifiers };
      const conflict = checkConflict(rid, proposed);

      if (conflict) {
        setConflictInfo({
          editingId: rid,
          conflicting: conflict,
          proposedKey: e.key,
          proposedModifiers: modifiers,
        });
      } else {
        setUserOverride(rid, proposed);
        finish(rid);
      }
    };

    window.addEventListener('keydown', handler, true);
    onCleanup(() => window.removeEventListener('keydown', handler, true));
  });

  const keyId = (bindingId: string) => `${titleId}-${bindingId}`;

  /** Changes redraw the row, and answers go with their question, so the keyboard returns to the key. */
  function finish(bindingId: string) {
    setRecordingId(null);
    setConflictInfo(null);
    document.getElementById(keyId(bindingId))?.focus();
  }

  function handleOverride() {
    const info = conflictInfo();
    if (!info) return;
    // Revert the conflicting binding to its preset/default, then apply the proposed one
    clearUserOverride(info.conflicting.id);
    setUserOverride(info.editingId, {
      key: info.proposedKey,
      modifiers: info.proposedModifiers,
    });
    finish(info.editingId);
  }

  function handleSwap() {
    const info = conflictInfo();
    if (!info) return;
    // Find the current key+modifiers of the editing binding
    const editingBinding = allBindings().find((b) => b.id === info.editingId);
    if (!editingBinding) return;
    // Assign the proposed combo to the editing binding
    setUserOverride(info.editingId, {
      key: info.proposedKey,
      modifiers: info.proposedModifiers,
    });
    // Assign the editing binding's old combo to the conflicting binding
    setUserOverride(info.conflicting.id, {
      key: editingBinding.key,
      modifiers: editingBinding.modifiers,
    });
    finish(info.editingId);
  }

  async function handleResetAll() {
    const confirmed = await appConfirm('Reset all keybindings to defaults for the current preset?');
    if (confirmed) {
      resetAllBindings();
    }
  }

  const hasOverrides = () => {
    const presetOverrides = store.keybindingOverridesByPreset[store.keybindingPreset];
    return !!presetOverrides && Object.keys(presetOverrides).length > 0;
  };
  const sections = () => groupByCategory(allBindings());

  function secondaryText(binding: KeyBinding): string | null {
    if (binding.note) return binding.note;
    if (binding.escapeSequence) {
      return '\u2192 ' + escapeSequenceName(binding.escapeSequence);
    }
    if (binding.action === 'copy') return '\u2192 Copy';
    if (binding.action === 'paste') return '\u2192 Paste';
    return null;
  }

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      width="540px"
      zIndex={LAYER}
      labelledBy={titleId}
      panelStyle={{ gap: '20px' }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'space-between',
        }}
      >
        <h2
          id={titleId}
          style={{ margin: '0', 'font-size': '17px', color: theme.fg, 'font-weight': '600' }}
        >
          Keyboard shortcuts
        </h2>
        <DialogCloseButton label="Close help" onClick={() => props.onClose()} />
      </div>

      {/* Preset selector row */}
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          gap: '8px',
        }}
      >
        <select
          aria-label="Shortcut preset"
          value={store.keybindingPreset}
          onChange={(e) => selectPreset(e.currentTarget.value)}
          style={{
            background: theme.bgInput,
            color: theme.fg,
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-sm)',
            padding: '4px 8px',
            'font-size': '12px',
            cursor: 'pointer',
            flex: '1',
          }}
        >
          <For each={[...PRESETS]}>
            {(preset) => (
              <option value={preset.id}>
                {preset.name}
                {preset.id === store.keybindingPreset && hasOverrides() ? ' (modified)' : ''}
              </option>
            )}
          </For>
        </select>
        <button
          class="btn-with-icon"
          onClick={handleResetAll}
          style={{
            background: 'transparent',
            border: `1px solid ${theme.border}`,
            color: theme.fgMuted,
            'border-radius': 'var(--radius-sm)',
            padding: '4px 10px',
            'font-size': '11px',
            cursor: 'pointer',
            'white-space': 'nowrap',
          }}
        >
          <UndoIcon size={12} />
          Reset all
        </button>
      </div>

      {/* Binding sections */}
      <For each={sections()}>
        {(section) => (
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
            <div
              style={{
                'font-size': '12px',
                color: theme.fgMuted,
                'text-transform': 'uppercase',
                'letter-spacing': '0.05em',
                'font-weight': '600',
              }}
            >
              {section.category}
            </div>
            <For each={section.bindings}>
              {(binding) => {
                const recording = () => recordingId() === binding.id;
                const overridden = () => isOverridden(binding.id);
                const conflict = () => {
                  const info = conflictInfo();
                  return info && info.editingId === binding.id ? info : null;
                };
                const secondary = secondaryText(binding);

                return (
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        'justify-content': 'space-between',
                        'align-items': 'center',
                        padding: '4px 0',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          'flex-direction': 'column',
                          gap: '1px',
                        }}
                      >
                        <span
                          style={{
                            color: theme.fgMuted,
                            'font-size': '12px',
                            ...(binding.unbound ? { opacity: '0.5' } : {}),
                          }}
                        >
                          {binding.description}
                        </span>
                        <Show when={secondary}>
                          <span style={{ color: theme.fgSubtle, 'font-size': '11px' }}>
                            {secondary}
                          </span>
                        </Show>
                      </div>
                      <div style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>
                        <Show when={overridden()}>
                          <button
                            class="icon-btn"
                            onClick={() => {
                              clearUserOverride(binding.id);
                              finish(binding.id);
                            }}
                            title="Reset to default"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: theme.fgMuted,
                              cursor: 'pointer',
                              'font-size': '13px',
                              padding: '0 2px',
                              'line-height': '1',
                            }}
                          >
                            {'\u21BA'}
                          </button>
                        </Show>
                        <kbd
                          id={keyId(binding.id)}
                          class="keybinding-key"
                          role="button"
                          tabIndex={0}
                          aria-label={
                            binding.unbound
                              ? `${binding.description}: unbound, click to assign`
                              : `${binding.description}: ${formatKeyCombo(binding)}, click to rebind`
                          }
                          onClick={() => {
                            if (recording()) {
                              setRecordingId(null);
                              setConflictInfo(null);
                            } else {
                              setConflictInfo(null);
                              setRecordingId(binding.id);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              if (recording()) {
                                setRecordingId(null);
                                setConflictInfo(null);
                              } else {
                                setConflictInfo(null);
                                // Defer activation so the Enter/Space keyup
                                // has time to fire before the recording
                                // listener attaches.
                                setTimeout(() => setRecordingId(binding.id), 0);
                              }
                            }
                          }}
                          style={{
                            background: recording() ? theme.accent : theme.bgInput,
                            border: `1px solid ${recording() ? theme.accent : overridden() ? theme.accent : theme.border}`,
                            'border-radius': 'var(--radius-xs)',
                            padding: '2px 8px',
                            'font-size': '11px',
                            color: recording()
                              ? theme.accentText
                              : binding.unbound
                                ? theme.fgMuted
                                : overridden()
                                  ? theme.accent
                                  : theme.fg,
                            'font-family': "'JetBrains Mono', monospace",
                            'white-space': 'nowrap',
                            cursor: 'pointer',
                            'user-select': 'none',
                            ...(recording()
                              ? { animation: 'keybind-pulse 1s ease-in-out infinite' }
                              : {}),
                          }}
                        >
                          {recording()
                            ? 'Press shortcut...'
                            : binding.unbound
                              ? '\u2014'
                              : formatKeyCombo(binding)}
                        </kbd>
                      </div>
                    </div>

                    {/* Conflict warning */}
                    <Show when={conflict()}>
                      {(info) => (
                        <div
                          style={{
                            background: `color-mix(in srgb, ${theme.warning} 8%, transparent)`,
                            border: `1px solid color-mix(in srgb, ${theme.warning} 20%, transparent)`,
                            'border-radius': 'var(--radius-sm)',
                            padding: '6px 10px',
                            'margin-top': '4px',
                            'margin-bottom': '4px',
                            'font-size': '11px',
                            color: theme.warning,
                            display: 'flex',
                            'flex-direction': 'column',
                            gap: '6px',
                          }}
                        >
                          <span role="alert">
                            Already used by &ldquo;{info().conflicting.description}&rdquo; (
                            {info().conflicting.layer})
                          </span>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              class="btn-secondary"
                              onClick={handleOverride}
                              style={{
                                background: theme.bgInput,
                                border: `1px solid ${theme.border}`,
                                color: theme.fg,
                                'border-radius': 'var(--radius-xs)',
                                padding: '2px 8px',
                                'font-size': '11px',
                                cursor: 'pointer',
                              }}
                            >
                              Override
                            </button>
                            <button
                              class="btn-secondary"
                              onClick={handleSwap}
                              style={{
                                background: theme.bgInput,
                                border: `1px solid ${theme.border}`,
                                color: theme.fg,
                                'border-radius': 'var(--radius-xs)',
                                padding: '2px 8px',
                                'font-size': '11px',
                                cursor: 'pointer',
                              }}
                            >
                              Swap
                            </button>
                            <button
                              class="btn-secondary"
                              onClick={() => finish(binding.id)}
                              style={{
                                background: 'transparent',
                                border: `1px solid ${theme.border}`,
                                color: theme.fgMuted,
                                'border-radius': 'var(--radius-xs)',
                                padding: '2px 8px',
                                'font-size': '11px',
                                cursor: 'pointer',
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        )}
      </For>

      {/* Pulse animation for recording mode */}
      <style>{`
        @keyframes keybind-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.6; }
        }
      `}</style>
    </Dialog>
  );
}
