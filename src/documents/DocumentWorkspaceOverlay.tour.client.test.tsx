import { Show, createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { Dialog } from '../components/Dialog';
import { invoke } from '../lib/ipc';
import { GIST_LABEL } from '../lib/understanding-tour';
import { setStore, store } from '../store/core';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import {
  closeDocumentWorkspace,
  documentStore,
  openDocumentFile,
  openDocumentWorkspace,
} from './store';

const channels = vi.hoisted(
  () =>
    [] as {
      onmessage: ((message: { type: string; text?: string; exitCode?: number }) => void) | null;
    }[],
);
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      channels.push(this);
    }
  },
}));
vi.mock('../lib/shell', () => ({ openInEditor: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock('./RightPanel', () => ({ RightPanel: () => <div /> }));

// Long enough to be worth a tour; the tour refuses a document it could repeat whole.
const FILLER = 'The rest of this design note goes into detail nobody needs here. '.repeat(30);
const FILES: Record<string, string> = {
  'sync.md': `# Sync design\n\nDevices exchange operations, never whole files.\n\n## Replay\n\nEvery device replays the op log in order.\n\n${FILLER}\n`,
  'short.md': '# Short\n\nNothing to walk through.\n',
};
const card = (over: Record<string, unknown>) => ({
  label: 'KEY DECISION',
  body: 'Body text.',
  tone: 'neutral',
  ...over,
});
const TOUR_JSON = JSON.stringify({
  gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
  cards: [
    card({
      title: 'Operations, not files',
      source: 'Devices exchange operations, never whole files.',
    }),
    card({ title: 'Replay keeps devices equal', source: 'Every device replays the op log' }),
  ],
});

let dispose: (() => void) | undefined;
let host: HTMLElement;
/** Where the backend finds the project's code; null where it finds none. */
let codeFolder: string | null;

beforeEach(() => {
  localStorage.clear();
  codeFolder = '/docs';
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    const path = String(args?.documentPath);
    if (channel === IPC.DocumentCodeFolder) return codeFolder;
    if (channel !== IPC.ReadDocument) return [];
    return {
      content: FILES[path] ?? '',
      missing: !(path in FILES),
      headSha: 'abc',
      branch: 'main',
      dirty: false,
    };
  });
  setStore({
    documentWorkspacesEnabled: true,
    availableAgents: [],
    projects: [
      {
        id: 'docs',
        name: 'Docs',
        path: '/docs',
        color: '',
        kind: 'document',
        documentPath: 'sync.md',
      },
    ],
  });
});

afterEach(() => {
  closeDocumentWorkspace();
  dispose?.();
  document.body.replaceChildren();
  localStorage.clear();
  channels.length = 0;
  setStore({
    projects: [],
    activeDocumentProjectId: null,
    documentWorkspacesEnabled: false,
    tasks: {},
    agents: {},
    activeTaskId: null,
    activeAgentId: null,
    askCodeProvider: 'claude',
    askCodeModel: 'sonnet',
  });
  setStore('askCodeEffort', 'claude', undefined);
  vi.clearAllMocks();
});

/** The workspace on its document; `beside` stands for what the app shows next to it. */
async function mount(beside?: () => JSX.Element) {
  await openDocumentWorkspace('docs');
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <>
        <Show when={store.activeDocumentProjectId}>
          <DocumentWorkspacePanel />
        </Show>
        {beside?.()}
      </>
    ),
    host,
  );
}

/** Rewrite lives in the header's More menu; opens it when closed. */
const MENU_ITEM: Record<string, RegExp> = {
  Rewrite: /^Compare agents' proposals/,
};
const openMenu = () => {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  if (trigger?.getAttribute('aria-expanded') === 'false') trigger.click();
};
const toolbarButton = (label: string) => {
  // The tour has its own button in the header, outside the menu.
  if (label === 'Tour') {
    const tour = host.querySelector<HTMLButtonElement>(
      '.docws-header-actions button[aria-label="Take a tour"], .docws-header-actions button[aria-label="End the tour"]',
    );
    if (!tour) throw new Error('No Tour button in the header');
    return tour;
  }
  openMenu();
  const pattern = MENU_ITEM[label];
  const found = [...host.querySelectorAll('button')].find((b) =>
    pattern ? pattern.test(b.textContent?.trim() ?? '') : b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No ${label} button in the menu`);
  return found;
};
const balloon = () => document.querySelector<HTMLElement>('.doc-tour-balloon');
const tourButton = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.doc-tour button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name} on the tour`);
  return found;
};

/** Starts the tour from the toolbar and lets the model's cards arrive. */
async function startTour() {
  await vi.waitFor(() => expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('false'));
  toolbarButton('Tour').click();
  await vi.waitFor(() => expect(channels.length).toBeGreaterThan(0));
  const run = channels[channels.length - 1];
  run.onmessage?.({ type: 'chunk', text: TOUR_JSON });
  run.onmessage?.({ type: 'done', exitCode: 0 });
  await vi.waitFor(() => tourButton('Next'));
}

it('offers the tour in the header without opening the More menu', async () => {
  await mount();

  const more = host.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  expect(more?.getAttribute('aria-expanded')).toBe('false');
  await vi.waitFor(() => expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('false'));
  expect(toolbarButton('Tour').textContent?.trim()).toBe('Tour');

  openMenu();
  const items = [...document.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(items).not.toContain('Take a tour');
  expect(document.body.textContent).toContain('Tour settings');
});

it('offers no tour of a document too short to need one', async () => {
  await mount();
  await openDocumentFile('short.md');

  expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('true');
  expect(toolbarButton('Tour').title).toBe('This document is too short for a tour.');
});

it('says why the tour is off when its greyed-out button is clicked', async () => {
  await mount();
  await openDocumentFile('short.md');
  const why = () => host.querySelector('.docws-header-actions [role="status"]');
  expect(why()?.textContent ?? '').toBe('');

  toolbarButton('Tour').click();

  expect(why()?.textContent).toBe('This document is too short for a tour.');
  expect(why()?.classList.contains('is-shown')).toBe(true);
  expect(balloon()).toBeNull();
  expect(channels).toHaveLength(0);

  toolbarButton('Tour').dispatchEvent(new FocusEvent('blur'));
  expect(why()?.textContent ?? '').toBe('');

  toolbarButton('Tour').click();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  toolbarButton('Tour').dispatchEvent(escape);
  expect(why()?.textContent ?? '').toBe('');
  expect(why()?.classList.contains('is-shown')).toBe(false);
  expect(escape.defaultPrevented).toBe(true);
});

it('does not bring back a closed reason for a later document', async () => {
  await mount();
  await openDocumentFile('short.md');
  const why = () => host.querySelector('.docws-header-actions [role="status"]');
  toolbarButton('Tour').click();
  expect(why()?.classList.contains('is-shown')).toBe(true);

  await openDocumentFile('sync.md');
  await vi.waitFor(() => expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('false'));
  await openDocumentFile('short.md');

  expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('true');
  expect(why()?.classList.contains('is-shown')).toBe(false);
});

it('ends a running tour when the composer takes the document', async () => {
  await mount();
  await startTour();

  toolbarButton('Rewrite').click();

  expect(balloon()).toBeNull();
  expect(toolbarButton('Tour').getAttribute('aria-pressed')).toBe('false');
  expect(toolbarButton('Tour').title).toBe('Close the editor, composer or review first.');
});

it('hands the ticked notes to a rewrite of the whole document and ends the tour', async () => {
  await mount();
  await startTour();
  tourButton('Next').click();
  tourButton('Unclear in the doc').click();
  tourButton('Notes for the doc: 1').click();

  tourButton('Improve the document').click();

  expect(balloon()).toBeNull();
  expect(documentStore.composerDraft?.mode).toBe('proposals');
  expect(documentStore.composerDraft?.text).toContain(
    'the reader marked the passage as unclear: "Devices exchange operations, never whole files."',
  );
});

it('waits behind a dialog the app opens during the tour, and is back on its stop after', async () => {
  const [open, setOpen] = createSignal(false);
  await mount(() => (
    <Dialog open={open()} onClose={() => setOpen(false)} ariaLabel="Settings">
      Settings
    </Dialog>
  ));
  await startTour();
  tourButton('Next').click();

  setOpen(true);

  expect(balloon()).toBeNull();
  expect(toolbarButton('Tour').getAttribute('aria-pressed')).toBe('true');

  setOpen(false);

  expect(balloon()?.querySelector('.doc-tour-title')?.textContent).toBe('Operations, not files');
});

it('shows the read view while a tour runs and gives the editor back after it', async () => {
  await mount();
  await vi.waitFor(() => expect(host.querySelector('.docws-editor-pane.is-hidden')).toBeNull());
  await startTour();
  expect(host.querySelector('.docws-editor-pane.is-hidden')).not.toBeNull();
  expect(host.querySelector('.docws-scroll.is-hidden')).toBeNull();

  toolbarButton('Tour').click();

  expect(balloon()).toBeNull();
  await vi.waitFor(() => expect(host.querySelector('.docws-scroll.is-hidden')).not.toBeNull());
  expect(host.querySelector('.docws-editor-pane.is-hidden')).toBeNull();
});

const codeCheck = () => {
  openMenu();
  const label = [...host.querySelectorAll('label')].find((el) =>
    el.textContent?.includes('Check against the code'),
  );
  const input = label?.querySelector('input');
  if (!label || !input) throw new Error('No code check switch in the menu');
  return { label, input };
};
const tourRequests = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
    .map(([, args]) => (args as { purpose?: string }).purpose);

it('starts a tour that leaves the code alone unless the check is switched on', async () => {
  await mount();
  expect(host.querySelector('.docws-tour-check')).toBeNull();
  expect(codeCheck().input.checked).toBe(false);

  await startTour();

  expect(tourRequests()).toEqual(['understand']);
});

it('lets the tour read the code once the check in Tour options is on', async () => {
  await mount();
  await vi.waitFor(() => expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('false'));

  codeCheck().input.click();
  await startTour();

  expect(tourRequests()).toEqual(['understand-code']);
});

it('offers no code check where the backend finds no code beside the document', async () => {
  codeFolder = null;
  await mount();
  await vi.waitFor(() => expect(toolbarButton('Tour').getAttribute('aria-disabled')).toBe('false'));

  expect(codeCheck().input.disabled).toBe(true);
  expect(codeCheck().label.title).toContain('No code was found');
});

it('offers no code check from a provider that cannot read the repository', async () => {
  setStore('askCodeProvider', 'minimax');
  await mount();

  expect(codeCheck().input.disabled).toBe(true);
  expect(codeCheck().label.title).toContain('needs Claude Code or Codex');
  setStore('askCodeProvider', 'claude');
});

const modelSelect = () => {
  codeCheck();
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Tour model"]');
  if (!select) throw new Error('No tour model in Tour options');
  return select;
};
/** The row the select shows; happy-dom's `selectedOptions` goes stale after a change. */
const shown = (select: HTMLSelectElement) => select.options[select.selectedIndex]?.textContent;
const choose = (select: HTMLSelectElement, value: string) => {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

it('picks the model tours run on in Tour options, shared with the tour menus elsewhere', async () => {
  setStore('askCodeModel', 'haiku');
  await mount();

  const select = modelSelect();
  expect([...select.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
    'Claude Code',
    'Codex',
    'MiniMax',
  ]);
  expect(shown(select)).toBe('haiku');
  // This backend lists no Codex models; the group says so rather than standing empty.
  const codex = select.querySelector<HTMLOptionElement>('optgroup[label="Codex"] option');
  expect([codex?.textContent, codex?.disabled]).toEqual(['No Codex models found', true]);

  choose(select, 'claude:opus');
  expect([store.askCodeProvider, store.askCodeModel]).toEqual(['claude', 'opus']);
  // A pick in a Tour model menu elsewhere shows here too.
  setStore('askCodeModel', 'fable');
  expect(shown(select)).toBe('fable');

  // MiniMax cannot read the repository, so the check beside it turns off.
  choose(select, 'minimax:MiniMax-M4');
  expect([store.askCodeProvider, store.askCodeModel]).toEqual(['minimax', 'MiniMax-M4']);
  expect(shown(select)).toBe('MiniMax-M4');
  setStore('askCodeModel', 'MiniMax-M2.7');
  expect(select.value).toBe('minimax:MiniMax-M2.7');
  expect(shown(select)).toContain('MiniMax-M2.7');
  expect(codeCheck().input.disabled).toBe(true);
});

it('names a Codex model it has no row for instead of showing another one', async () => {
  setStore({ askCodeProvider: 'codex', askCodeModel: 'gpt-retired' });
  await mount();

  expect(shown(modelSelect())).toBe('Codex · gpt-retired');
});

const effortSelect = () => {
  codeCheck();
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Tour reasoning"]');
  if (!select) throw new Error('No tour reasoning in Tour options');
  return select;
};
const tourEfforts = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
    .map(([, args]) => (args as { effort?: string }).effort);

it('picks how hard the tour model reasons in Tour options, and the tour runs at it', async () => {
  await mount();

  const select = effortSelect();
  expect([...select.options].map((option) => option.textContent)).toEqual([
    'Low',
    'Medium',
    'High',
    'Xhigh',
    'Max',
  ]);
  // Claude Code's own level until one is picked.
  expect(shown(select)).toBe('Medium');

  choose(select, 'high');
  expect(store.askCodeEffort.claude).toBe('high');
  await startTour();

  expect(tourEfforts()).toEqual(['high']);
});

it('offers and sends no reasoning level for a model that has none', async () => {
  setStore('askCodeProvider', 'minimax');
  setStore('askCodeEffort', 'claude', 'high');
  await mount();

  const select = effortSelect();
  expect([select.disabled, shown(select)]).toEqual([true, 'Default']);
  await startTour();

  expect(tourEfforts()).toEqual([undefined]);
});
