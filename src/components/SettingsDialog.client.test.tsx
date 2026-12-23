import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { closeShownDialogs, isTopmost } from '../lib/dialog-stack';
import { setStore, store } from '../store/core';
import { openSettingsTab, toggleHelpDialog, toggleSettingsDialog } from '../store/focus';
import { refreshSpConnection } from '../store/superProductivity';
import { HelpDialog } from './HelpDialog';
import { SETTINGS_TABS, SettingsDialog } from './SettingsDialog';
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
  [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find((panel) => !panel.hidden);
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
  setStore({ showSettingsDialog: false, showHelpDialog: false });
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

it('opens the keyboard shortcuts in front, which return to the button', async () => {
  dispose?.();
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  dispose = render(
    () => (
      <>
        <HelpDialog open={store.showHelpDialog} onClose={() => setStore('showHelpDialog', false)} />
        <SettingsDialog open onClose={vi.fn()} />
      </>
    ),
    host,
  );
  const button = [...document.querySelectorAll('button')].find(
    (element) => element.textContent === 'Open shortcuts',
  );
  button?.focus();
  button?.click();
  await vi.waitFor(() => expect(document.activeElement).not.toBe(button));
  expect(isTopmost('help')).toBe(true);
  press('Escape');
  await vi.waitFor(() => expect(document.activeElement).toBe(button));
  expect(store.showHelpDialog).toBe(false);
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

describe('search', () => {
  it('finds settings on every tab by label, help text and everyday words', () => {
    expect(search('notification')[0]).toBe('Desktop notifications, General · App');
    expect(search('rebase')).toEqual([]);
    expect(search('git log')).toEqual([
      'Keep original commit times when merging, Tasks · Merging and pull requests',
    ]);
    expect(search('dark mode')[0]).toBe('Mode, Appearance · Theme');
    expect(search('font size')).toEqual(['Terminal font, Terminal and chat']);
    expect(search('islands light')).toEqual(['Theme, Appearance']);
    const create = 'Create new, Appearance · Theme';
    for (const words of ['create theme', 'new theme', 'import theme'])
      expect(search(words), words).toEqual([create]);
    expect(search('custom theme')).toEqual([create, 'Theme, Appearance']);
    expect(search('new card')).toEqual(['Add card, Cards · Your cards']);
    const orchestrate =
      'Allow agents to orchestrate tasks, Orchestration · Tasks started by agents';
    expect(search('coordinator')).toContain(orchestrate);
    expect(search('subtasks')).toContain(orchestrate);
    expect(search('markdown')).toEqual([
      'Document workspaces, Experimental · Experimental features',
    ]);
  });

  it('finds the settings of a section by what the section says about itself', () => {
    setStore('availableAgents', [
      { id: 'claude-code', name: 'Claude Code', available: true },
    ] as typeof store.availableAgents);
    expect(search('api key')).toEqual(['Claude Code, Agents · Agent environment']);
    setStore('availableAgents', []);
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

  it('takes in a setting that shows up later, and stays on the one it was on', async () => {
    const position = (label: string) =>
      results().findIndex((row) => row.firstElementChild?.textContent === label);
    const last = search('agents').at(-1)?.split(', ')[0] ?? '';
    press('ArrowUp');
    expect(position('Default image')).toBe(-1);
    setStore('dockerAvailable', true);
    await vi.waitFor(() => expect(position('Default image')).toBeGreaterThan(-1));
    expect(position('Default image')).toBeLessThan(position(last));
    expect(results()[position(last)].getAttribute('aria-selected')).toBe('true');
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
    expect(document.activeElement?.closest('[data-setting="Theme"]')).not.toBeNull();
  });

  it('shows the choice that takes the focus when the setting is taller than the page', () => {
    let height = 0;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.setting ? height : 60;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const goToTheme = (settingHeight: number) => {
      height = settingHeight;
      search('islands light');
      press('Enter');
      expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
      expect(scroll).toHaveBeenLastCalledWith({ block: 'center' });
      return scroll.mock.contexts.at(-1);
    };
    expect(goToTheme(900)).toBe(document.activeElement);
    expect(goToTheme(200)).toBe(document.activeElement?.closest('[data-setting]'));
    vi.restoreAllMocks();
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
    setStore('settingsTabRequest', 'questions');
    expect(selectedTab()).toBe('Q&A and tours');
    expect(searchField().value).toBe('');
  });
});

describe('with every setting that depends on another one shown', () => {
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
  });

  /** Super Productivity's tags arrive a moment after its settings are shown. */
  const tagsShown = () =>
    vi.waitFor(() => expect(document.body.textContent).toContain('Unplanned tag'));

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
        : (field.getAttribute('aria-label') ??
          (field.closest('label') ?? document.querySelector(`label[for="${field.id}"]`))
            ?.textContent)
      )?.trim() ?? ''
    );
  }

  it('gives every field a name', async () => {
    const names: Record<string, string[]> = {};
    for (const { label } of SETTINGS_TABS) {
      selectTab(label);
      if (label === 'Integrations') await tagsShown();
      const fields = document.querySelectorAll('[role="tabpanel"] :is(input, select, textarea)');
      names[label] = [...fields].map(nameOf);
      expect(names[label], label).not.toContain('');
    }
    expect(names.Appearance).toContain('Inactive column opacity');
    // The label alone; the help text describes the field instead of naming it.
    expect(names.General).toContain('Desktop notifications');
    // The conditions above did their part: these four are easily lost.
    expect(names.General).toContain('CPU target (%)');
    expect(names.Integrations).toContain('Bugfix');
    expect(names.Agents).toContain('Default image');
    expect(names['Q&A and tours']).toContain('MiniMax API key');
  });

  // The search reads the page, so what no `data-setting` covers can never be found.
  it('lets the search find every field, under a name that is shown', async () => {
    search('model');
    await tagsShown();
    const inPanels = <E extends Element>(selector: string) => [
      ...document.querySelectorAll<E>(`[role="tabpanel"] :is(${selector})`),
    ];
    const hidden = (field: Element) => !field.closest('[data-setting]');
    expect(inPanels('input, select, textarea').filter(hidden).map(nameOf)).toEqual([]);
    expect(
      inPanels('button')
        .filter(hidden)
        .map((button) => button.textContent),
    ).toEqual([]);

    const settings = inPanels<HTMLElement>('[data-setting]');
    expect(settings.length).toBeGreaterThan(50);
    for (const setting of settings) {
      const shown = (setting.closest('[data-settings-section]') ?? setting).textContent;
      expect(shown).toContain(setting.dataset.setting);
    }
    expect(search('minimax key')).toEqual(['MiniMax API key, Q&A and tours · Code Q&A and tours']);
    expect(search('category tags')).toEqual(['Category tags, Integrations · Super Productivity']);
  });

  it('finds a setting that is still loading as soon as it is there', async () => {
    expect(search('category tags')).toEqual([]);
    await vi.waitFor(() => expect(results()).toHaveLength(1));
    expect(results()[0].textContent).toContain('Category tags');
  });

  it('names each group of choices and says which one is on', () => {
    setStore('appearanceMode', 'system');
    const chosen = () =>
      Object.fromEntries(
        [...document.querySelectorAll('[role="tabpanel"] [role="group"]')].map((group) => [
          nameOf(group),
          group.querySelectorAll('[aria-pressed="true"]').length,
        ]),
      );
    selectTab('Appearance');
    expect(chosen()).toEqual({
      Mode: 1,
      'Dark theme': 1,
      'Light theme': 1,
      'Usage meters show': 1,
    });
    selectTab('Terminal and chat');
    expect(chosen()).toEqual({ 'Terminal font': 1 });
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
  selectTab('Integrations');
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
