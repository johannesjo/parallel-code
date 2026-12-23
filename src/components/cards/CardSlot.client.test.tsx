import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlotValue } from '../../lib/card-slots';
import { IPC } from '../../../electron/ipc/channels';
import { CardLinkHost } from './CardLinks';
import { setStore, store } from '../../store/core';
import type { Task } from '../../store/types';
import { CardSlot } from './CardSlot';

const { mockInvoke, mockOpenInEditor, mockOpenFileInEditor } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockOpenInEditor: vi.fn(() => Promise.resolve()),
  mockOpenFileInEditor: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../lib/ipc', () => ({ invoke: mockInvoke }));
vi.mock('../../lib/shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/shell')>()),
  openInEditor: mockOpenInEditor,
  openFileInEditor: mockOpenFileInEditor,
}));

let dispose: (() => void) | undefined;

/** IPC calls other than a listed file's check that it is still there. */
const readCalls = () =>
  mockInvoke.mock.calls.filter(([channel]) => channel !== IPC.CheckPathExists);

afterEach(() => {
  mockInvoke.mockReset();
  mockOpenInEditor.mockClear();
  mockOpenFileInEditor.mockClear();
  setStore('editorCommand', '');
  vi.restoreAllMocks();
  dispose?.();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('CardSlot text', () => {
  it('confirms a copy, then offers to copy again', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'note', type: 'text', label: 'Note' }}
          value={{ type: 'text', text: 'Ship it' }}
        />
      ),
      document.body,
    );
    const button = () => document.body.querySelector('button');
    button()?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledWith('Ship it');
    expect(button()?.textContent).toBe('Copied');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(button()?.textContent).toBe('Copy');
  });
});

describe('CardSlot before it has a value', () => {
  const show = (showLabel: boolean) => {
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'risks', type: 'items', label: 'Risks' }}
          value={undefined}
          showLabel={showLabel}
        />
      ),
      document.body,
    );
  };

  it('holds its place with a dash under its label', () => {
    show(true);
    expect(document.body.querySelector('.slot')?.textContent).toBe('Risks–');
  });

  it('says so in words when it has no label to explain a dash', () => {
    show(false);
    expect(document.body.querySelector('.slot')?.textContent).toBe('Nothing yet');
  });
});

describe('CardSlot lists', () => {
  it('says None for a list that found nothing, not the empty placeholder', () => {
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'risks', type: 'items', label: 'Risks' }}
          value={{ type: 'items', items: [] }}
        />
      ),
      document.body,
    );
    expect(document.body.querySelector('.card-empty')?.textContent).toBe('None');
    expect(document.body.querySelector('.slot-placeholder')).toBeNull();
  });
});

describe('CardSlot items', () => {
  const show = (item: { text: string; file?: string; turn?: number }) => {
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'look', type: 'items', label: 'Look at' }}
          value={{ type: 'items', items: [{ severity: 'info', ...item }] }}
          showLabel={false}
        />
      ),
      document.body,
    );
  };

  it('puts the file in full under the text, not in the tag beside it', () => {
    show({ text: 'Timeout is fixed', file: 'src/components/settings/cards/CardSlotsEditor.tsx' });
    expect(document.body.querySelector('.slot-row-text .slot-item-file')?.textContent).toBe(
      'src/components/settings/cards/CardSlotsEditor.tsx',
    );
    expect(document.body.querySelector('.slot-item-tag')).toBeNull();
  });

  it('tags an item without a file with its turn', () => {
    show({ text: 'Backoff caps at 30 s', turn: 3 });
    expect(document.body.querySelector('.slot-item-tag')?.textContent).toBe('turn 3');
  });

  it('leaves out the label where the card name already says it', () => {
    show({ text: 'Backoff caps at 30 s' });
    expect(document.body.querySelector('.slot-label')).toBeNull();
  });
});

describe('CardSlot when its value changes', () => {
  const NOTE = { id: 'now', type: 'line', label: 'Now' } as const;
  const line = (text: string): SlotValue => ({ type: 'line', text });
  const show = (first: SlotValue | undefined) => {
    const [value, setValue] = createSignal(first);
    dispose = render(() => <CardSlot slot={NOTE} value={value()} />, document.body);
    return setValue;
  };
  const flashed = () => document.body.querySelector('.slot')?.hasAttribute('data-flash');

  it('does not flash the values it opens with', () => {
    show(line('Write the migration'));
    expect(flashed()).toBe(false);
  });

  it('flashes a value that changed, so a pane left open shows what is new', () => {
    const setValue = show(line('Write the migration'));
    setValue(line('Run the tests'));
    expect(flashed()).toBe(true);
  });

  it('flashes a first value arriving', () => {
    const setValue = show(undefined);
    setValue(line('Write the migration'));
    expect(flashed()).toBe(true);
  });

  it('stays still when a run returns the same value again', () => {
    const setValue = show(line('Write the migration'));
    setValue(line('Write the migration'));
    expect(flashed()).toBe(false);
  });
});

describe('CardSlot add-up lists', () => {
  it('shows fewer again after showing every earlier item', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((text) => ({
      text,
      severity: 'info' as const,
    }));
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'log', type: 'items', label: 'Log', addUp: true }}
          value={{ type: 'items', items }}
        />
      ),
      document.body,
    );
    const rows = () => document.body.querySelectorAll('.slot-row-text').length;
    const button = () => document.body.querySelector<HTMLButtonElement>('.slot-list button');
    expect(rows()).toBe(5);
    expect(button()?.textContent).toBe('+ 1 earlier');
    button()?.click();
    expect(rows()).toBe(6);
    expect(button()?.textContent).toBe('Show fewer');
    button()?.click();
    expect(rows()).toBe(5);
  });
});

describe('CardSlot image previews', () => {
  const PNG = 'data:image/png;base64,AAAA';

  it('previews an image item from the worktree and opens it full size', async () => {
    mockInvoke.mockResolvedValue(PNG);
    const onOpen = vi.fn();
    const items = [
      { text: 'shots/home.png', severity: 'info' as const, file: 'shots/home.png' },
      { text: 'src/app.ts', severity: 'info' as const, file: 'src/app.ts' },
    ];
    dispose = render(
      () => (
        <CardLinkHost root="/wt" onOpen={onOpen}>
          <CardSlot
            slot={{ id: 'links', type: 'items', label: 'Links' }}
            value={{ type: 'items', items }}
          />
        </CardLinkHost>
      ),
      document.body,
    );
    await vi.waitFor(() =>
      expect(document.body.querySelector('.slot-item-preview img')).not.toBeNull(),
    );
    // Only the image is read, from the worktree; the source file gets no preview.
    expect(readCalls()).toHaveLength(1);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ReadImageFile, { filePath: '/wt/shots/home.png' });
    expect(document.body.querySelectorAll('.slot-item-preview')).toHaveLength(1);
    // A link that is its own file shows its path once.
    expect(document.body.querySelectorAll('.slot-item-file')).toHaveLength(0);
    document.body.querySelector<HTMLButtonElement>('.slot-item-preview')?.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(document.body.querySelector('[aria-label="Image viewer"]')).not.toBeNull(),
    );
  });

  it('shows no preview for an image that cannot be read', async () => {
    mockInvoke.mockRejectedValue(new Error('ENOENT'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'links', type: 'items', label: 'Links' }}
          value={{
            type: 'items',
            items: [{ text: 'Shot', severity: 'info', file: '/tmp/gone.png' }],
          }}
        />
      ),
      document.body,
    );
    // The box holds its place while the image loads, then goes once the read fails.
    expect(document.body.querySelector('.slot-item-preview')).not.toBeNull();
    await vi.waitFor(() => expect(document.body.querySelector('.slot-item-preview')).toBeNull());
    expect(document.body.querySelector('.slot-item-file')?.textContent).toBe('/tmp/gone.png');
  });

  it('steps through a card’s image previews in card order across folders', async () => {
    mockInvoke.mockResolvedValue(PNG);
    const items = ['z/first.png', 'notes.md', 'a/second.png'].map((file) => ({
      text: file,
      file,
      severity: 'info' as const,
    }));
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          <CardSlot
            slot={{ id: 'links', type: 'items', label: 'Links' }}
            value={{ type: 'items', items }}
          />
        </CardLinkHost>
      ),
      document.body,
    );
    const preview = () => document.querySelector<HTMLButtonElement>('.slot-item-preview');
    await vi.waitFor(() => expect(preview()?.disabled).toBe(false));
    preview()?.click();
    document.querySelector<HTMLButtonElement>('[title="Next image (→)"]')?.click();
    await vi.waitFor(() =>
      expect(document.querySelector('canvas[aria-label="second.png, marked up"]')).not.toBeNull(),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ListSiblingImages, expect.anything());
  });
});

describe('CardSlot links', () => {
  const linkItems = (items: { text: string; file?: string; at?: number }[]) => (
    <CardSlot
      slot={{ id: 'links', type: 'items', label: 'Links' }}
      value={{ type: 'items', items: items.map((item) => ({ ...item, severity: 'info' })) }}
    />
  );
  // A link by its target, the first line of its title: a file shows only its name.
  const link = (target: string) =>
    [...document.body.querySelectorAll<HTMLButtonElement>('.slot-item-link')].find(
      (el) => el.title.split('\n')[0] === target,
    );
  const menuLabels = () =>
    [...document.body.querySelectorAll('[role="menu"] [role="menuitem"]')].map((el) =>
      el.textContent?.trim(),
    );

  it('opens a web link in the browser, and offers it with a copy on right-click', () => {
    mockInvoke.mockResolvedValue(undefined);
    const onOpen = vi.fn();
    dispose = render(
      () => (
        <CardLinkHost root="/wt" onOpen={onOpen}>
          {linkItems([{ text: 'https://example.com/spec' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    link('https://example.com/spec')?.click();
    expect(mockInvoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, {
      url: 'https://example.com/spec',
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    link('https://example.com/spec')?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    expect(menuLabels()).toEqual(['Open in browser', 'Copy link']);
  });

  const rightClick = (text: string) =>
    link(text)?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }),
    );

  it('opens a file with its default action on click, and its menu only on right-click', () => {
    setStore('editorCommand', '');
    mockInvoke.mockResolvedValue('');
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([{ text: 'src/app.ts', file: 'src/app.ts' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    // With no editor set, a source file opens in its default app, as a terminal link does.
    link('src/app.ts')?.click();
    expect(mockInvoke).toHaveBeenCalledWith(IPC.OpenPath, { filePath: '/wt/src/app.ts' });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    rightClick('src/app.ts');
    expect(menuLabels()).toEqual([
      'Open with default app',
      'Show in folder',
      'Copy path',
      'Copy relative path',
    ]);
  });

  it('opens a source file in the editor on click, when one is set', () => {
    setStore('editorCommand', 'code');
    const onOpen = vi.fn();
    dispose = render(
      () => (
        <CardLinkHost root="/wt" onOpen={onOpen}>
          {linkItems([{ text: 'src/app.ts', file: 'src/app.ts' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    link('src/app.ts')?.click();
    expect(mockOpenInEditor).toHaveBeenCalledWith('code', '/wt/src/app.ts');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('jumps to the line a key-line link names', () => {
    setStore('editorCommand', 'code');
    mockInvoke.mockResolvedValue('');
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([{ text: 'Guard', file: 'src/app.ts:42' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    link('src/app.ts:42')?.click();
    expect(mockOpenFileInEditor).toHaveBeenCalledWith('/wt', 'src/app.ts', {
      line: 42,
      editorCommand: 'code',
    });
  });

  it('opens a changed file in its diff, with the side panel in the menu, as the terminal does', () => {
    const openDiff = vi.fn();
    const openInSidePanel = vi.fn();
    const places = {
      changes: { has: (path: string) => path === 'src/app.ts', open: openDiff },
      openInSidePanel,
    };
    dispose = render(
      () => (
        <CardLinkHost root="/wt" places={places}>
          {linkItems([
            { text: 'Guard', file: 'src/app.ts:42' },
            { text: 'docs/a.md', file: 'docs/a.md' },
          ])}
        </CardLinkHost>
      ),
      document.body,
    );
    link('src/app.ts:42')?.click();
    expect(openDiff).toHaveBeenCalledWith('src/app.ts');
    rightClick('docs/a.md');
    expect(menuLabels()).toContain('Open in side panel');
    rightClick('src/app.ts:42');
    // A card link opens on a plain click, so no Cmd/Ctrl+click hint.
    const diffEntry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Open in changes',
    );
    expect(diffEntry?.title).toBe("This file's diff in the changes dialog");
  });

  it('never runs a script on click: with no editor set, it has no default action', () => {
    mockInvoke.mockResolvedValue('');
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([{ text: 'docs/deploy.sh', file: 'docs/deploy.sh' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    link('docs/deploy.sh')?.click();
    expect(readCalls()).toEqual([]);
    expect(mockOpenInEditor).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens an image in the viewer on click', () => {
    mockInvoke.mockResolvedValue('data:image/png;base64,AA==');
    const onOpen = vi.fn();
    dispose = render(
      () => (
        <CardLinkHost root="/wt" onOpen={onOpen}>
          {linkItems([{ text: 'shots/a.png', file: 'shots/a.png' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    link('shots/a.png')?.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('says on hover how long ago a link was picked up', () => {
    vi.useFakeTimers({ now: 10 * 60_000 });
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([
            { text: 'https://example.com/spec', at: 3 * 60_000 },
            { text: 'docs/old.md', file: 'docs/old.md' },
          ])}
        </CardLinkHost>
      ),
      document.body,
    );
    const hover = (text: string) => {
      link(text)?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      link(text)?.dispatchEvent(new MouseEvent('mouseenter'));
      return link(text)?.title;
    };
    expect(hover('https://example.com/spec')).toBe('https://example.com/spec\nPicked up 7m ago');
    // Collected before items kept their time: the path alone.
    expect(hover('docs/old.md')).toBe('docs/old.md');
  });

  const menuItem = (label: string) =>
    [...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(
      (el) => el.textContent?.trim() === label,
    );

  it('shows a web link by its host and the end of its path, the whole URL in its title', () => {
    const url = 'https://github.com/org/repo/pull/123?tab=checks';
    dispose = render(
      () => <CardLinkHost root="/wt">{linkItems([{ text: url }])}</CardLinkHost>,
      document.body,
    );
    expect(link(url)?.textContent).toBe('github.com/…/pull/123');
  });

  it('offers to open a web link in the task’s browser preview', () => {
    const url = 'http://localhost:5173/settings';
    setStore('tasks', 't1', { id: 't1', name: 'T', canvasTabs: [] } as unknown as Task);
    dispose = render(
      () => (
        <CardLinkHost root="/wt" taskId="t1">
          {linkItems([{ text: url }])}
        </CardLinkHost>
      ),
      document.body,
    );
    rightClick(url);
    expect(menuLabels()).toEqual(['Open in browser', 'Open in browser preview', 'Copy link']);
    menuItem('Open in browser preview')?.click();
    expect(store.tasks.t1.browserUrl).toBe(url);
    expect(store.tasks.t1.canvasOpen).toBe(true);
    // The click opens no system browser.
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.ShellOpenExternal, expect.anything());
  });

  it('offers to remove a link from its card, last in its menu', () => {
    const onRemove = vi.fn();
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          <CardSlot
            slot={{ id: 'links', type: 'items', label: 'Links', addUp: true }}
            value={{ type: 'items', items: [{ text: 'https://example.com', severity: 'info' }] }}
            onRemoveItem={onRemove}
          />
        </CardLinkHost>
      ),
      document.body,
    );
    rightClick('https://example.com');
    expect(menuLabels().at(-1)).toBe('Remove from card');
    menuItem('Remove from card')?.click();
    expect(onRemove).toHaveBeenCalledWith({ text: 'https://example.com', severity: 'info' });
  });

  it('marks a listed file that is no longer there', async () => {
    mockInvoke.mockImplementation((channel: string, args: { path?: string }) =>
      Promise.resolve(channel === IPC.CheckPathExists ? args.path !== '/wt/docs/gone.md' : ''),
    );
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          <CardSlot
            slot={{ id: 'links', type: 'items', label: 'Links', addUp: true }}
            value={{
              type: 'items',
              items: [
                { text: 'docs/gone.md', file: 'docs/gone.md', severity: 'info' },
                { text: 'docs/here.md', file: 'docs/here.md', severity: 'info' },
              ],
            }}
          />
        </CardLinkHost>
      ),
      document.body,
    );
    await vi.waitFor(() =>
      expect(document.body.querySelector('li[data-missing] .slot-item-tag')?.textContent).toBe(
        'not found',
      ),
    );
    expect(document.body.querySelectorAll('li[data-missing]')).toHaveLength(1);
    expect(link('docs/gone.md')?.closest('li')?.hasAttribute('data-missing')).toBe(true);
  });

  it('stays plain text where the card has no task, as in the settings preview', () => {
    dispose = render(
      () => linkItems([{ text: 'https://example.com' }, { text: 'src/a.ts', file: 'src/a.ts' }]),
      document.body,
    );
    expect(document.body.querySelector('.slot-item-link')).toBeNull();
    expect(document.body.querySelector('[title="src/a.ts"]')?.textContent).toBe('a.ts');
  });

  it('shows a file by its name, with the full path in its title', () => {
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([{ text: 'e2e/out/home.png', file: 'e2e/out/home.png' }])}
        </CardLinkHost>
      ),
      document.body,
    );
    expect(link('e2e/out/home.png')?.textContent).toBe('home.png');
  });

  it('shows full paths for files that share a name', () => {
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          {linkItems([
            { text: 'a/index.md', file: 'a/index.md' },
            { text: 'b/index.md', file: 'b/index.md' },
            { text: 'c/notes.md', file: 'c/notes.md' },
          ])}
        </CardLinkHost>
      ),
      document.body,
    );
    expect(link('a/index.md')?.textContent).toBe('a/index.md');
    expect(link('b/index.md')?.textContent).toBe('b/index.md');
    expect(link('c/notes.md')?.textContent).toBe('notes.md');
  });

  it('counts a file hidden behind "earlier" when names clash', () => {
    const items = ['old/plan.md', 'a.md', 'b.md', 'c.md', 'd.md', 'new/plan.md'].map((path) => ({
      text: path,
      file: path,
      severity: 'info' as const,
    }));
    dispose = render(
      () => (
        <CardLinkHost root="/wt">
          <CardSlot
            slot={{ id: 'links', type: 'items', label: 'Links', addUp: true }}
            value={{ type: 'items', items: [...items].reverse() }}
          />
        </CardLinkHost>
      ),
      document.body,
    );
    expect(link('old/plan.md')).toBeUndefined();
    expect(link('new/plan.md')?.textContent).toBe('new/plan.md');
  });
});

describe('CardSlot status rows', () => {
  it('spins for a row still running, as the card head does', () => {
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'ci', type: 'status', label: 'CI' }}
          value={{ type: 'status', rows: [{ state: 'running', text: 'Unit tests' }] }}
        />
      ),
      document.body,
    );
    expect(document.body.querySelector('li .slot-mark .status-glyph-spinner')).not.toBeNull();
  });

  it('puts a question mark only before what is not known', () => {
    dispose = render(
      () => (
        <CardSlot
          slot={{ id: 'status', type: 'status', label: 'Status' }}
          value={{
            type: 'status',
            rows: [
              { state: 'info', text: 'Uncommitted changes' },
              { state: 'unknown', text: 'Could not check for conflicts with main' },
            ],
          }}
        />
      ),
      document.body,
    );
    expect([...document.querySelectorAll('li')].map((row) => row.textContent)).toEqual([
      '·Uncommitted changes',
      '?Could not check for conflicts with main',
    ]);
  });
});
