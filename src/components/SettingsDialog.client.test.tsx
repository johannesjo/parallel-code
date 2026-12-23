import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { closeShownDialogs } from '../lib/dialog-stack';
import { setStore, store } from '../store/core';
import { toggleHelpDialog, toggleSettingsDialog } from '../store/focus';
import { refreshSpConnection } from '../store/superProductivity';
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
  const label = [...document.querySelectorAll('#settings-panel-agents label')].find((element) =>
    element.textContent?.includes('Allow agents to orchestrate tasks'),
  );
  const input = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error('Missing agent orchestration switch');
  return input;
}

function mount(onClose = () => {}): void {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <SettingsDialog open onClose={onClose} />, host);
}

function searchField(): HTMLInputElement {
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
  if (!field) throw new Error('Missing search field');
  return field;
}

const results = () => [...document.querySelectorAll<HTMLElement>('li[role="option"]')];

/** Types into the search and returns what it offers, each as "label, place". */
function search(query: string): string[] {
  const field = searchField();
  field.focus();
  field.value = query;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return results().map((row) => [...row.children].map((part) => part.textContent).join(', '));
}

function press(key: string, target: EventTarget | null = document.activeElement): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target?.dispatchEvent(event);
  return event;
}

const shownPanel = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find(
    (panel) => panel.style.display !== 'none',
  );
const selectedTab = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  setStore('mcpOrchestrationEnabled', true);
  setStore('preferUiMode', false);
  mount();
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it('groups agent orchestration and child update controls in the Agents tab', () => {
  selectTab('Agents');
  expect(document.querySelector('#settings-panel-agents')?.textContent).toContain(
    'Allow agents to orchestrate tasks',
  );
  expect(document.querySelector('#settings-panel-agents')?.textContent).toContain(
    'Child update delay',
  );
  expect(document.querySelector('#settings-panel-agents')?.textContent).not.toContain(
    'Coordinator mode',
  );
  selectTab('AI assist');
  expect(document.querySelector('#settings-panel-ai')?.textContent).toContain('Voice tours');
  selectTab('Experimental');
  expect(document.querySelector('#settings-panel-experimental')?.textContent).toContain(
    'Document workspaces',
  );
  expect(document.querySelector('#settings-panel-experimental')?.textContent).not.toContain(
    'Voice tours',
  );
  expect(document.querySelector('#settings-panel-experimental')?.textContent).not.toContain(
    'Coordinator mode',
  );
});

it('waits for backend acknowledgement before displaying the disabled setting', async () => {
  let acknowledge: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation(
    () => new Promise<void>((resolve) => (acknowledge = resolve)),
  );
  selectTab('Agents');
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
  selectTab('Agents');
  const checkbox = orchestrationCheckbox();
  checkbox.click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Backend unavailable'),
  );
  expect(store.mcpOrchestrationEnabled).toBe(true);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(false);
});

it('toggles the global UI mode preference in Agents settings', () => {
  selectTab('Agents');
  const label = [...document.querySelectorAll('label')].find((element) =>
    element.textContent?.includes('Start supported tasks in Chat'),
  );
  const checkbox = label?.querySelector('input');
  expect(checkbox).toBeDefined();
  expect(checkbox?.checked).toBe(false);
  checkbox?.click();
  expect(store.preferUiMode).toBe(true);
  expect(checkbox?.checked).toBe(true);
  checkbox?.click();
  expect(store.preferUiMode).toBe(false);
});

it('scrolls the active tab from the dialog while keeping its heading and tabs outside', () => {
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!panel) throw new Error('Missing settings dialog');

  for (const label of ['General', 'Appearance', 'Agents', 'AI assist', 'Experimental']) {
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
  selectTab('AI assist');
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
  selectTab('AI assist');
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
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);

  press('ArrowLeft');
  expect(document.activeElement?.textContent).toBe('Experimental');
  expect(document.querySelector('#settings-panel-experimental')).not.toBeNull();
  press('ArrowRight');
  expect(document.activeElement?.textContent).toBe('General');
  press('End');
  expect(document.activeElement?.textContent).toBe('Experimental');
  press('Home');
  expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement?.textContent).toBe('General');
});

it('loads Codex models only once the AI assist tab shows the Codex provider', () => {
  setStore('askCodeProvider', 'codex');
  expect(codexModelsModule.loadCodexModels).not.toHaveBeenCalled();
  selectTab('AI assist');
  expect(codexModelsModule.loadCodexModels).toHaveBeenCalled();
  setStore('askCodeProvider', 'claude');
});

it('keeps the propagate default in place but disabled while orchestration is off', () => {
  setStore('mcpOrchestrationEnabled', false);
  selectTab('Agents');
  const label = [...document.querySelectorAll('#settings-panel-agents label')].find((element) =>
    element.textContent?.includes('Propagate skip-permissions to sub-tasks'),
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

describe('search', () => {
  it('finds settings on every tab by label, help text and everyday words', () => {
    expect(search('notification')[0]).toBe('Desktop notifications, General · Behavior');
    expect(search('rebase')).toEqual([]);
    expect(search('git log')).toEqual([
      'Keep original commit times when merging, General · Behavior',
    ]);
    expect(search('dark mode')[0]).toBe('Mode, Appearance');
    expect(search('font size')).toEqual(['Terminal font, Appearance · Terminal']);
    expect(search('islands light')).toEqual(['Themes, Appearance']);
    expect(search('custom theme')).toEqual(['Themes, Appearance']);
    expect(search('new card')).toEqual(['Add card, Cards']);
    expect(search('coordinator')).toContain(
      'Allow agents to orchestrate tasks, Agents · Orchestration',
    );
    expect(search('subtasks')).toContain(
      'Allow agents to orchestrate tasks, Agents · Orchestration',
    );
    expect(search('markdown')).toEqual(['Document workspaces, Experimental']);
  });

  it('puts settings named like the search first', () => {
    const labels = search('tasks').map((row) => row.split(', ')[0].toLowerCase());
    const named = labels.map((label) => /\btask/.test(label));
    expect(named.indexOf(false)).toBeGreaterThan(0);
    expect(named.lastIndexOf(true)).toBeLessThan(named.indexOf(false));
  });

  it('does not offer a setting that is not shown right now', () => {
    expect(search('docker image')).toEqual([]);
    setStore('dockerAvailable', true);
    search('');
    expect(search('docker image')).toEqual(['Default image, Agents · Docker isolation']);
    setStore('dockerAvailable', false);
  });

  it('says so when nothing matches', () => {
    expect(search('no such thing')).toEqual([]);
    expect(document.querySelector('[role="status"].task-switcher-empty')?.textContent?.trim()).toBe(
      'No setting matches.',
    );
  });

  it('goes to the setting chosen with the keyboard and points it out', () => {
    const count = search('sidebar').length;
    expect(count).toBeGreaterThan(2);
    const active = () => results().findIndex((row) => row.getAttribute('aria-selected') === 'true');
    expect(active()).toBe(0);
    press('ArrowUp');
    expect(active()).toBe(count - 1);
    press('ArrowDown');
    press('ArrowDown');
    expect(active()).toBe(1);
    expect(searchField().getAttribute('aria-activedescendant')).toBe(results()[1].id);
    const label = results()[1].firstElementChild?.textContent;

    press('Enter');
    expect(searchField().value).toBe('');
    expect(results()).toEqual([]);
    expect(selectedTab()).toBe('Appearance');
    const setting = document.activeElement?.closest<HTMLElement>('[data-setting]');
    expect(setting?.dataset.setting).toBe(label);
    expect(setting?.hasAttribute('data-flash')).toBe(true);
    expect(shownPanel()?.contains(document.activeElement)).toBe(true);
  });

  it('goes to a clicked setting, on the choice it has now', () => {
    search('theme');
    results()[0].click();
    expect(selectedTab()).toBe('Appearance');
    expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement?.closest('[data-setting="Themes"]')).not.toBeNull();
  });

  it('puts the keyboard on a setting that is disabled right now', () => {
    setStore('mcpOrchestrationEnabled', false);
    search('propagate');
    press('Enter');
    expect((document.activeElement as HTMLElement).dataset.setting).toBe(
      'Propagate skip-permissions to sub-tasks',
    );
  });

  it('ends with Escape before that closes the dialog, back where it began', () => {
    dispose?.();
    const onClose = vi.fn();
    mount(onClose);
    selectTab('Agents');
    const panel = shownPanel();
    if (!panel) throw new Error('Missing panel');
    panel.scrollTop = 300;
    panel.dispatchEvent(new Event('scroll'));
    for (const from of [searchField(), document.querySelector('[role="dialog"]')]) {
      search('theme');
      expect(selectedTab()).toBeUndefined();
      expect(shownPanel()).toBeUndefined();
      // As the browser does with an element it no longer displays.
      panel.scrollTop = 0;
      press('Escape', from);
      expect(searchField().value).toBe('');
      expect(selectedTab()).toBe('Agents');
      // The very same one: what was typed but not saved in it is still there.
      expect(shownPanel()).toBe(panel);
      expect(panel.scrollTop).toBe(300);
      expect(onClose).not.toHaveBeenCalled();
    }
    press('Escape', searchField());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('starts with typing, unless a text field has the focus', () => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    dialog?.focus();
    // Not prevented, so the browser puts the character into the field focused meanwhile.
    expect(press('d').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(searchField());

    dialog?.focus();
    expect(press('/').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(searchField());

    dialog?.focus();
    press(' ');
    press('PageDown');
    expect(document.activeElement).toBe(dialog);

    // A checkbox takes no letters, so it is no reason not to search.
    document.querySelector<HTMLElement>('[role="tabpanel"] [type="checkbox"]')?.focus();
    press('d');
    expect(document.activeElement).toBe(searchField());

    selectTab('Cards');
    const select = document.querySelector<HTMLElement>('[role="tabpanel"] select');
    select?.focus();
    press('s');
    expect(document.activeElement).toBe(select);
  });

  it('gives way to a tab that is clicked or asked for', () => {
    search('theme');
    selectTab('Cards');
    expect(selectedTab()).toBe('Cards');
    expect(searchField().value).toBe('');

    search('theme');
    setStore('settingsTabRequest', 'ai');
    expect(selectedTab()).toBe('AI assist');
    expect(searchField().value).toBe('');
  });
});

describe('with every setting that depends on another one shown', () => {
  const TAB_LABELS = ['General', 'Appearance', 'Agents', 'AI assist', 'Cards', 'Experimental'];
  const conditions = {
    dockerAvailable: true,
    superProductivityGrouping: 'block',
    superProductivityPickBlock: true,
    modelTaskNames: true,
    finishReview: true,
    askCodeProvider: 'minimax',
    voiceToursEnabled: true,
  } as const;
  let before: Partial<typeof store>;

  beforeEach(async () => {
    dispose?.();
    document.body.replaceChildren();
    before = Object.fromEntries(
      Object.keys(conditions).map((key) => [key, store[key as keyof typeof store]]),
    );
    setStore(conditions);
    vi.stubGlobal('electron', { ipcRenderer: { on: () => () => undefined } });
    vi.mocked(invoke).mockImplementation(async (channel) => {
      if (channel === IPC.GetTaskCpuLimit) return { enabled: false, percent: 50 };
      if (channel === IPC.SuperProductivityGetState) return 'connected';
      if (channel === IPC.SuperProductivityListTags)
        return { ok: true, value: [{ id: 'bugfix', title: 'Bugfix' }] };
      return undefined;
    });
    mount();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Bugfix'));
  });

  afterEach(async () => {
    setStore(before);
    vi.unstubAllGlobals();
    vi.mocked(invoke).mockResolvedValue('not_configured');
    await refreshSpConnection();
  });

  /** What a screen reader calls a field: the words that label it. */
  function nameOf(field: Element): string {
    const labelledBy = field.getAttribute('aria-labelledby');
    return (
      (labelledBy
        ? document.getElementById(labelledBy)?.textContent
        : (field.getAttribute('aria-label') ?? field.closest('label')?.textContent)
      )?.trim() ?? ''
    );
  }

  it('gives every field a name', () => {
    const names: Record<string, string[]> = {};
    for (const label of TAB_LABELS) {
      selectTab(label);
      const fields = document.querySelectorAll('[role="tabpanel"] :is(input, select, textarea)');
      names[label] = [...fields].map(nameOf);
      expect(names[label], label).not.toContain('');
    }
    expect(names.Appearance).toContain('Inactive column opacity');
    // The label alone; the help text describes the field instead of naming it.
    expect(names.General).toContain('Desktop notifications');
    // The conditions above did their part: these four are easily lost.
    expect(names.General).toEqual(expect.arrayContaining(['CPU target (%)', 'Bugfix']));
    expect(names.Agents).toContain('Default image');
    expect(names['AI assist']).toContain('MiniMax API key');
  });

  // The search reads the page, so what no `data-setting` covers can never be found.
  it('lets the search find every field, under a name that is shown', () => {
    search('model');
    const inPanels = <E extends Element>(selector: string) => [
      ...document.querySelectorAll<E>(`[role="tabpanel"] :is(${selector})`),
    ];
    const hidden = (field: Element) => !field.closest('[data-setting]');
    expect(inPanels('input, select, textarea').filter(hidden).map(nameOf)).toEqual([]);
    const sectionOf = (element: Element) =>
      element.closest('[data-settings-section], [data-setting="Themes"]');
    expect(
      inPanels('button')
        .filter((button) => hidden(button) && !sectionOf(button)?.querySelector('[data-setting]'))
        .map((button) => button.textContent),
    ).toEqual([]);

    const settings = inPanels<HTMLElement>('[data-setting]');
    expect(settings.length).toBeGreaterThan(50);
    for (const setting of settings) {
      const shown = (sectionOf(setting) ?? setting).textContent;
      expect(shown).toContain(setting.dataset.setting);
    }
    expect(search('minimax key')).toEqual(['MiniMax API key, AI assist · Ask about code']);
    expect(search('tags unplanned')).toEqual(['Tags, General · Super Productivity']);
  });

  it('names each group of choices and says which one is on', () => {
    setStore('appearanceMode', 'system');
    selectTab('Appearance');
    const chosen = Object.fromEntries(
      [...document.querySelectorAll('[role="tabpanel"] [role="group"]')].map((group) => [
        nameOf(group),
        group.querySelectorAll('[aria-pressed="true"]').length,
      ]),
    );
    expect(chosen).toEqual({
      Mode: 1,
      'Dark theme': 1,
      'Light theme': 1,
      'Terminal font': 1,
    });
    setStore('appearanceMode', 'dark');
  });
});

it('closes with its shortcut in front, but not unseen under another dialog', () => {
  dispose?.();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <>
        <HelpDialog open={store.showHelpDialog} onClose={vi.fn()} />
        <SettingsDialog open={store.showSettingsDialog} onClose={vi.fn()} />
      </>
    ),
    host,
  );
  toggleSettingsDialog();
  expect(store.showSettingsDialog).toBe(true);
  toggleHelpDialog();
  toggleSettingsDialog();
  expect(store.showSettingsDialog).toBe(true);
  toggleHelpDialog();
  expect(store.showHelpDialog).toBe(false);
  toggleSettingsDialog();
  expect(store.showSettingsDialog).toBe(false);
});

it('stays for an access token that is not used yet', async () => {
  dispose?.();
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.SuperProductivityGetState ? 'not_configured' : undefined,
  );
  const onClose = vi.fn();
  mount(onClose);
  await refreshSpConnection();
  const token = document.querySelector<HTMLInputElement>(
    'input[aria-label="Super Productivity access token"]',
  );
  const enter = (value: string) => {
    if (token) token.value = value;
    token?.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  enter('secret');
  closeShownDialogs();
  expect(onClose).not.toHaveBeenCalled();
  enter('');
  closeShownDialogs();
  expect(onClose).toHaveBeenCalledOnce();
});
