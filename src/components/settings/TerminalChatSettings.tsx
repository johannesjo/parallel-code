import { For, Show } from 'solid-js';
import { getTerminalFontFamily, LIGATURE_FONTS } from '../../lib/fonts';
import {
  setDisableClaudeUiMode,
  setPreferUiMode,
  setShowChatToolCalls,
  setShowPromptInput,
  setTerminalFont,
  setTerminalScreenReaderMode,
  store,
} from '../../store/store';
import { shortcutHint } from '../../store/keybindings';
import { SettingsCheckboxRow, SettingsGroup, SettingsNote, SettingsSection } from './settings-ui';

export function TerminalChatSettings(props: { fonts: string[] }) {
  return (
    <>
      <SettingsSection
        title="Chat"
        description="Claude Code and Codex tasks can run in a chat instead of a terminal. Switch between the two in the task header."
      >
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Start new tasks in Chat"
            checked={store.preferUiMode}
            onChange={setPreferUiMode}
            description="Applies to new Claude Code and Codex tasks."
          />
          <SettingsCheckboxRow
            label="Use Chat for Claude Code"
            checked={!store.disableClaudeUiMode}
            onChange={(on) => setDisableClaudeUiMode(!on)}
            description="When off, Claude conversations reopen in the terminal. A chat that is open stays one until you switch it."
          />
          <SettingsCheckboxRow
            label="Show tool calls in Chat"
            checked={store.showChatToolCalls}
            onChange={setShowChatToolCalls}
            description="Lists every command, file read and edit. When off, Chat shows what the agent changed, with a count that opens the calls behind it."
          />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Terminal">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Show prompt box below the terminal"
            checked={store.showPromptInput}
            onChange={setShowPromptInput}
            description="When off, the terminal fills the panel and takes the focus when you open a task."
          />
          <SettingsCheckboxRow
            label="Screen reader mode"
            keywords="accessibility"
            checked={store.terminalScreenReaderMode}
            onChange={setTerminalScreenReaderMode}
            description="Exposes terminal output to assistive technologies. May slow the terminal down."
          />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection
        title="Terminal font"
        description={
          <>
            To change the text size, zoom the app in{shortcutHint('app.zoom-in')} or out
            {shortcutHint('app.zoom-out')}.
          </>
        }
      >
        <div
          class="settings-choices"
          data-setting="Terminal font"
          data-setting-keywords="typeface bigger smaller"
        >
          <div role="group" aria-label="Terminal font" class="settings-font-grid">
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
            <SettingsNote>
              The terminal shows this font without its ligatures (joined characters), to stay fast.
            </SettingsNote>
          </Show>
        </div>
      </SettingsSection>
    </>
  );
}
