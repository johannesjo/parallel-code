import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { openSettingsTab } from '../store/store';
import { HelpDialog } from './HelpDialog';
import { SettingsDialog } from './SettingsDialog';
import * as codexModelsModule from '../lib/codex-models';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../lib/fonts', () => ({
  DEFAULT_TERMINAL_FONT: 'monospace',
  getAvailableTerminalFonts: () => ['monospace'],
  fetchAvailableTerminalFonts: async () => ['monospace'],
  getTerminalFontFamily: () => 'monospace',
  LIGATURE_FONTS: new Set(),
}));

vi.mock('../lib/codex-models', async () => {
  const { createSignal } = await import('solid-js');
  const [models, setModels] = createSignal<unknown[]>([]);
  return { codexModels: models, loadCodexModels: vi.fn(), setCodexModels: setModels };
});

let dispose: (() => void) | undefined;

function selectTab(label: string): void {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (element) => element.textContent === label,
  );
  if (!tab) throw new Error(`Missing ${label} tab`);
  tab.click();
}

function orchestrationCheckbox(): HTMLInputElement {
  const label = [...document.querySelectorAll('#settings-panel-orchestration label')].find(
    (element) => element.textContent?.includes('Allow agents to orchestrate tasks'),
  );
  const input = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error('Missing agent orchestration switch');
  return input;
}

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  setStore('mcpOrchestrationEnabled', true);
  setStore('preferUiMode', false);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <SettingsDialog open onClose={() => {}} />, host);
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it('shows one page per kind of setting, with its settings on it', () => {
  const pages: [label: string, settings: string[]][] = [
    ['General', ['Desktop notifications', 'Resume agents on launch', 'Updates', 'Report a bug']],
    ['Appearance', ['Mode', 'Sidebar', 'Inactive column opacity', 'Usage meters show']],
    ['Terminal and chat', ['Start new tasks in Chat', 'Screen reader mode', 'Terminal font']],
    ['Agents', ['Auto-trust folders', 'Dangerously skip all confirms', 'Custom agents']],
    ['Orchestration', ['Allow agents to orchestrate tasks', 'Child update delay', 'consult']],
    [
      'Tasks',
      ['Name tasks with a model', 'Reviewer model', 'Keep original commit times', 'Babysit'],
    ],
    ['Cards', ['Show cards', 'Default AI model']],
    ['Q&A and tours', ['Provider', 'Voice tours']],
    ['Integrations', ['Editor command', 'Super Productivity']],
    ['Experimental', ['Document workspaces']],
  ];
  const tabs = [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
  expect(tabs).toEqual(pages.map(([label]) => label));
  for (const [label, settings] of pages) {
    selectTab(label);
    const panels = document.querySelectorAll('[role="tabpanel"]');
    expect(panels).toHaveLength(1);
    for (const setting of settings) expect(panels[0].textContent).toContain(setting);
  }
});

it('opens on the page asked for', () => {
  openSettingsTab('orchestration');
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    'Orchestration',
  );
  expect(store.settingsTabRequest).toBeNull();
});

it('waits for backend acknowledgement before displaying the disabled setting', async () => {
  let acknowledge: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation(
    () => new Promise<void>((resolve) => (acknowledge = resolve)),
  );
  selectTab('Orchestration');
  const checkbox = orchestrationCheckbox();
  checkbox.click();
  expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'orchestrationSetting',
    enabled: false,
  });
  expect(store.mcpOrchestrationEnabled).toBe(true);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(true);
  acknowledge?.();
  await vi.waitFor(() => expect(checkbox.disabled).toBe(false));
  expect(store.mcpOrchestrationEnabled).toBe(false);
  expect(checkbox.checked).toBe(false);
});

it('keeps the setting enabled and reports a rejected backend change', async () => {
  vi.mocked(invoke).mockRejectedValue(new Error('Backend unavailable'));
  selectTab('Orchestration');
  const checkbox = orchestrationCheckbox();
  checkbox.click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Backend unavailable'),
  );
  expect(store.mcpOrchestrationEnabled).toBe(true);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(false);
});

function checkbox(label: string): HTMLInputElement {
  const row = [...document.querySelectorAll('[role="tabpanel"] label')].find((element) =>
    element.textContent?.startsWith(label),
  );
  const input = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error(`Missing ${label} switch`);
  return input;
}

it('toggles the global UI mode preference', () => {
  selectTab('Terminal and chat');
  const toggle = checkbox('Start new tasks in Chat');
  expect(toggle.checked).toBe(false);
  toggle.click();
  expect(store.preferUiMode).toBe(true);
  expect(toggle.checked).toBe(true);
  toggle.click();
  expect(store.preferUiMode).toBe(false);
});

it('ticks Chat for Claude Code while the setting that disables it is off', () => {
  selectTab('Terminal and chat');
  const toggle = checkbox('Use Chat for Claude Code');
  expect(toggle.checked).toBe(true);
  toggle.click();
  expect(store.disableClaudeUiMode).toBe(true);
  expect(toggle.checked).toBe(false);
  toggle.click();
  expect(store.disableClaudeUiMode).toBe(false);
});

it('names a switch by its label and describes it by the text below', () => {
  selectTab('Terminal and chat');
  const toggle = checkbox('Start new tasks in Chat');
  const text = (attribute: string) =>
    document.getElementById(toggle.getAttribute(attribute) ?? '')?.textContent;
  expect(text('aria-labelledby')).toBe('Start new tasks in Chat');
  expect(text('aria-describedby')).toBe('Applies to new Claude Code and Codex tasks.');
});

it('keeps a typed number within its limits without rewriting it half typed', () => {
  selectTab('Orchestration');
  const label = [...document.querySelectorAll('label')].find((element) =>
    element.textContent?.startsWith('Child update delay'),
  );
  const field = document.getElementById(label?.getAttribute('for') ?? '') as HTMLInputElement;
  const type = (value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return [field.value, store.coordinatorNotificationDelayMs];
  };
  expect(type('1')).toEqual(['1', 60_000]);
  expect(type('12')).toEqual(['12', 12_000]);
  expect(type('120')).toEqual(['120', 120_000]);
  expect(type('1200')).toEqual(['300', 300_000]);
  const leave = (value: string) => {
    type(value);
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return [field.value, store.coordinatorNotificationDelayMs];
  };
  expect(leave('')).toEqual(['300', 300_000]);
  expect(leave('2')).toEqual(['5', 5_000]);
  setStore('coordinatorNotificationDelayMs', 60_000);
});

it('makes way for the keyboard shortcuts, which return focus to where it was', async () => {
  dispose?.();
  setStore('showSettingsDialog', false);
  const terminal = document.createElement('textarea');
  const host = document.createElement('div');
  document.body.replaceChildren(terminal, host);
  dispose = render(
    () => (
      <>
        <SettingsDialog
          open={store.showSettingsDialog}
          onClose={() => setStore('showSettingsDialog', false)}
        />
        <HelpDialog open={store.showHelpDialog} onClose={() => setStore('showHelpDialog', false)} />
      </>
    ),
    host,
  );
  terminal.focus();
  setStore('showSettingsDialog', true);
  await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));

  const button = [...document.querySelectorAll('button')].find(
    (element) => element.textContent === 'Open shortcuts',
  );
  button?.focus();
  button?.click();
  await vi.waitFor(() => expect(store.showHelpDialog).toBe(true));
  expect(store.showSettingsDialog).toBe(false);
  await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));
  setStore('showHelpDialog', false);
  await vi.waitFor(() => expect(document.activeElement).toBe(terminal));
});

it('describes a field by the text below its label', () => {
  selectTab('Q&A and tours');
  const provider = document.querySelector('[role="tabpanel"] select');
  const description = document.getElementById(provider?.getAttribute('aria-describedby') ?? '');
  expect(description?.textContent).toContain('Requires Claude Code to be installed');
});

it('fills the usage meters with what is left or what is used', () => {
  selectTab('Appearance');
  const group = document.querySelector('[role="group"][aria-label="Usage meters show"]');
  const [left, used] = [...(group?.querySelectorAll('button') ?? [])];
  expect(left.getAttribute('aria-pressed')).toBe('true');
  used.click();
  expect(store.showUsageAsUsed).toBe(true);
  expect(used.getAttribute('aria-pressed')).toBe('true');
  left.click();
  expect(store.showUsageAsUsed).toBe(false);
});

it('shows the picked model when picking it drops the saved one from the list', () => {
  setStore({ askCodeProvider: 'minimax', askCodeModel: 'MiniMax-Old' });
  selectTab('Q&A and tours');
  const model = document.querySelectorAll<HTMLSelectElement>('[role="tabpanel"] select')[1];
  expect(model.value).toBe('MiniMax-Old');
  model.value = 'MiniMax-M3';
  model.dispatchEvent(new Event('change', { bubbles: true }));
  expect(store.askCodeModel).toBe('MiniMax-M3');
  expect(model.value).toBe('MiniMax-M3');
  expect([...model.options].map((option) => option.value)).not.toContain('MiniMax-Old');
  setStore({ askCodeProvider: 'claude', askCodeModel: 'sonnet' });
});

it('scrolls the active tab from the dialog while keeping its heading and tabs outside', () => {
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!panel) throw new Error('Missing settings dialog');

  for (const label of ['General', 'Appearance', 'Orchestration', 'Q&A and tours']) {
    selectTab(label);
    const body = panel.querySelector<HTMLElement>('[data-dialog-scroll]');
    if (!body) throw new Error(`Missing ${label} scroll region`);
    expect(body.getAttribute('role')).toBe('tabpanel');
    expect(body.contains(panel.querySelector('h2'))).toBe(false);
    expect(body.contains(panel.querySelector('[role="tablist"]'))).toBe(false);
    expect(body.contains(panel.querySelector('[aria-label="Close settings"]'))).toBe(false);

    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    expect(body.scrollTop).toBe(200);
    expect(panel.scrollTop).toBe(0);
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(body.scrollTop).toBe(160);
  }
});

it('leaves native select keyboard handling alone inside the scrolling tab', () => {
  selectTab('Q&A and tours');
  const body = document.querySelector<HTMLElement>('[data-dialog-scroll]');
  const select = body?.querySelector('select');
  if (!body || !select) throw new Error('Missing settings select');
  const key = new KeyboardEvent('keydown', {
    key: 'ArrowDown',
    bubbles: true,
    cancelable: true,
  });
  select.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(false);
  expect(body.scrollTop).toBe(0);
});

it("names Codex's own default model once its list loads, with no placeholder before", async () => {
  const { setCodexModels } = codexModelsModule as unknown as {
    setCodexModels: (models: unknown[]) => void;
  };
  setStore('askCodeProvider', 'codex');
  setStore('askCodeModel', '');
  selectTab('Q&A and tours');
  // MiniMax is offered only for code Q&A, which tells its select from the reviewer's.
  const select = () =>
    [...document.querySelectorAll<HTMLSelectElement>('select')]
      .find((element) => [...element.options].some((option) => option.value === 'minimax'))
      ?.parentElement?.parentElement?.querySelectorAll('select')[1];
  await vi.waitFor(() => expect(select()?.options.length).toBe(0));
  setCodexModels([
    { slug: 'gpt-6-astra', displayName: 'GPT-6-Astra' },
    { slug: 'gpt-6-sol', displayName: 'GPT-6-Sol', isDefault: true },
  ]);
  await vi.waitFor(() => expect(select()?.value).toBe('gpt-6-sol'));
  expect([...(select()?.options ?? [])].map((option) => option.text)).toEqual([
    'GPT-6-Astra',
    'GPT-6-Sol',
  ]);
  setStore('askCodeProvider', 'claude');
});

it('moves selection and focus between tabs with arrow, Home and End keys', () => {
  const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const press = (key: string) =>
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  tabs()[0].focus();
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, ...Array(9).fill(-1)]);

  press('ArrowLeft');
  expect(document.activeElement?.textContent).toBe('Experimental');
  expect(document.querySelector('#settings-panel-experimental')).not.toBeNull();
  press('ArrowRight');
  expect(document.activeElement?.textContent).toBe('General');
  press('ArrowDown');
  expect(document.activeElement?.textContent).toBe('Appearance');
  press('ArrowUp');
  expect(document.activeElement?.textContent).toBe('General');
  press('End');
  expect(document.activeElement?.textContent).toBe('Experimental');
  press('Home');
  expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.textContent).toBe('General');
});

it('loads Codex models only once Q&A and tours shows the Codex provider', () => {
  setStore('askCodeProvider', 'codex');
  expect(codexModelsModule.loadCodexModels).not.toHaveBeenCalled();
  selectTab('Q&A and tours');
  expect(codexModelsModule.loadCodexModels).toHaveBeenCalled();
  setStore('askCodeProvider', 'claude');
});

it('keeps the propagate default in place but disabled while orchestration is off', () => {
  setStore('mcpOrchestrationEnabled', false);
  selectTab('Orchestration');
  const label = [...document.querySelectorAll('#settings-panel-orchestration label')].find(
    (element) => element.textContent?.includes('Propagate skip-permissions to sub-tasks'),
  );
  expect(label?.querySelector('input')?.disabled).toBe(true);
  setStore('mcpOrchestrationEnabled', true);
  expect(label?.querySelector('input')?.disabled).toBe(false);
});

it('opens a pre-filled bug report from the General tab', () => {
  setStore('availableAgents', [
    { id: 'claude-code', name: 'Claude Code', available: true },
    { id: 'codex', name: 'Codex CLI', available: false },
  ] as typeof store.availableAgents);
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent === 'Report a bug',
  );
  if (!button) throw new Error('Missing Report a bug button');
  button.click();
  const url = new URL(
    (
      vi.mocked(invoke).mock.calls.find(([channel]) => channel === IPC.ShellOpenExternal)?.[1] as {
        url: string;
      }
    ).url,
  );
  expect(url.searchParams.get('template')).toBe('bug_report.yml');
  expect(url.searchParams.get('agents')).toBe('Claude Code');
});
