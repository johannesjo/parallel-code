import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { IPC } from '../ipc/channels.js';
import { registerDocumentHandlers, stopAllDocumentWork } from './register.js';
import type { QuickEditTarget } from './types.js';

/**
 * What keeps running for a quick edit once no view shows it. Driven through the
 * handlers the app calls, so the link from closing a view to its sync is covered.
 */

type Handler = (event: unknown, args: Record<string, unknown>) => unknown;

const { handlers, dataDir } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: Record<string, unknown>) => unknown>(),
  dataDir: { path: '' },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
}));
vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => dataDir.path }));

const win = {
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: () => false,
  webContents: { send: () => {} },
} as unknown as BrowserWindow;

const POLL_MS = 700;
const KEY = 'doc:project:spec.md';
/** The sync's poll and the poll of the view's own document watcher. */
const TIMERS_WHILE_SHOWN = 2;

function call(channel: string, args: Record<string, unknown>): unknown {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler({}, args);
}

let folder = '';
let spec = '';

/** Opens the original the way the app does: the sync first, then the view's watcher. */
async function openInView(file = spec, key = KEY): Promise<{ root: string; copy: string }> {
  const target = (await call(IPC.OpenQuickEdit, { sourcePath: file })) as QuickEditTarget;
  const { projectRoot, documentPath } = target;
  call(IPC.StartDocumentWatcher, { key, projectRoot, documentPath });
  return { root: projectRoot, copy: path.join(projectRoot, documentPath) };
}

function closeView(): void {
  call(IPC.StopDocumentWatcher, { key: KEY });
}

const read = (file: string) => fs.readFileSync(file, 'utf8');

/** File events arrive in real time, so each look a moment later comes with one faked poll. */
const eventually = (check: () => void) =>
  vi.waitFor(
    () => {
      vi.advanceTimersByTime(POLL_MS);
      check();
    },
    { timeout: 4_000 },
  );

/** Polling stopped and stays so once the events of earlier writes have come in. */
async function paused(): Promise<void> {
  const stopped = () => eventually(() => expect(vi.getTimerCount()).toBe(0));
  await stopped();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await stopped();
}

beforeEach(() => {
  // Native, so Windows short names (RUNNER~1) come out spelled in full, as git spells them.
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-quickedit-idle-')));
  dataDir.path = path.join(folder, 'data');
  fs.mkdirSync(path.join(folder, 'docs'));
  spec = path.join(folder, 'docs', 'spec.md');
  fs.writeFileSync(spec, '# Spec\n');
  registerDocumentHandlers(win);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  stopAllDocumentWork();
  vi.restoreAllMocks();
  vi.useRealTimers();
  // Retried, as the view's last `git status` may still be running in there.
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// Git sets each copy up and file events take their time; a loaded run needs more than the default.
describe('a quick edit no view shows', { timeout: 20_000 }, () => {
  it('runs no timer when nothing is waiting to be saved', async () => {
    await openInView();
    expect(vi.getTimerCount()).toBe(TIMERS_WHILE_SHOWN);
    closeView();
    vi.advanceTimersByTime(POLL_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('saves an edit made just before closing, then runs no timer', async () => {
    const { copy } = await openInView();
    fs.writeFileSync(copy, '# Spec\n\nJust typed.\n');
    closeView();
    expect(read(spec)).toBe('# Spec\n\nJust typed.\n');
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
  });

  it('saves an edit that lands right behind the close, whether or not it is watched yet', async () => {
    const { copy } = await openInView();
    closeView();
    fs.writeFileSync(copy, '# Spec\n\nRight behind.\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(spec)).toBe('# Spec\n\nRight behind.\n');
  });

  it('saves an edit that lands after polling stopped', async () => {
    const { copy } = await openInView();
    closeView();
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
    fs.writeFileSync(copy, '# Spec\n\nSaved late.\n');
    await eventually(() => expect(read(spec)).toBe('# Spec\n\nSaved late.\n'));
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
  });

  it('syncs again when an agent writes to the original', async () => {
    const { copy } = await openInView();
    closeView();
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
    fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
    await eventually(() => expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n'));
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
  });

  it('polls for a full period after closing, as a new watch can miss the first moments', async () => {
    await openInView();
    vi.advanceTimersByTime(POLL_MS - 1);
    closeView();
    vi.advanceTimersByTime(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  // Windows may refuse to replace a folder while it is watched.
  it.skipIf(process.platform === 'win32')(
    'still notices the agent after the folder of the original was replaced',
    async () => {
      const { copy } = await openInView();
      closeView();
      await paused();
      fs.rmSync(path.dirname(spec), { recursive: true });
      fs.mkdirSync(path.dirname(spec));
      fs.writeFileSync(spec, '# Spec\n\nOther branch.\n');
      await eventually(() => expect(read(copy)).toBe('# Spec\n\nOther branch.\n'));
      await paused();
      fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
      await eventually(() => expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n'));
    },
  );

  it.skipIf(process.platform === 'win32')(
    'still notices the agent after the folder of the original was renamed and made anew',
    async () => {
      const { copy } = await openInView();
      closeView();
      await paused();
      fs.renameSync(path.dirname(spec), path.join(folder, 'old-docs'));
      fs.mkdirSync(path.dirname(spec));
      fs.writeFileSync(spec, '# Spec\n\nOther branch.\n');
      await eventually(() => expect(read(copy)).toBe('# Spec\n\nOther branch.\n'));
      await paused();
      fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
      await eventually(() => expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n'));
    },
  );

  it('tries again when the original cannot be read for a moment', async () => {
    const { copy } = await openInView();
    closeView();
    fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
    const readFile = fs.readFileSync;
    const locked = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string) => {
      if (file === spec) throw new Error('EBUSY: resource busy or locked');
      return readFile(file);
    }) as typeof fs.readFileSync);
    vi.advanceTimersByTime(POLL_MS * 2);
    locked.mockRestore();
    vi.advanceTimersByTime(POLL_MS);
    expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n');
  });

  it('keeps polling where only the original cannot be watched', async () => {
    const { root, copy } = await openInView();
    const watch = fs.watch;
    vi.spyOn(fs, 'watch').mockImplementation(((folder: string, ...rest: [never, never]) => {
      if (folder !== root) throw new Error('EMFILE: too many open files');
      return watch(folder, ...rest);
    }) as typeof fs.watch);
    closeView();
    vi.advanceTimersByTime(POLL_MS * 3);
    fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n');
  });

  it.each([
    ['its comments', ['.parallel', 'annotations.json'], '{"annotations":[{"id":"a1"}]}'],
    ['a plan of its agent', ['.claude', 'plans', 'plan.md'], '# Plan\n'],
  ])('still notices the agent when leaving keeps the copy for %s', async (_what, file, text) => {
    const { root, copy } = await openInView();
    const work = path.join(root, ...file);
    fs.mkdirSync(path.dirname(work), { recursive: true });
    fs.writeFileSync(work, text);
    closeView();
    expect(call(IPC.DiscardUnusedQuickEdit, { projectRoot: root })).toBe(false);
    await paused();
    fs.writeFileSync(spec, '# Spec\n\nFrom the agent.\n');
    await eventually(() => expect(read(copy)).toBe('# Spec\n\nFrom the agent.\n'));
  });

  it('leaves the document another view still shows polling', async () => {
    await openInView();
    const other = path.join(folder, 'docs', 'other.md');
    fs.writeFileSync(other, '# Other\n');
    const { copy } = await openInView(other, 'doc:project:other.md');
    closeView();
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(vi.getTimerCount()).toBe(TIMERS_WHILE_SHOWN);
    fs.writeFileSync(copy, '# Other\n\nTyped.\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(other)).toBe('# Other\n\nTyped.\n');
  });

  it('polls again once it is reopened', async () => {
    await openInView();
    closeView();
    vi.advanceTimersByTime(POLL_MS);
    const { copy } = await openInView();
    fs.writeFileSync(copy, '# Spec\n\nReopened.\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(spec)).toBe('# Spec\n\nReopened.\n');
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(vi.getTimerCount()).toBe(TIMERS_WHILE_SHOWN);
  });

  it('still hands its agent the latest text', async () => {
    const { root, copy } = await openInView();
    closeView();
    vi.advanceTimersByTime(POLL_MS);
    fs.writeFileSync(copy, '# Spec\n\nFor the agent.\n');
    call(IPC.SyncQuickEditForAgent, { projectRoot: root, sourcePath: spec });
    expect(read(spec)).toBe('# Spec\n\nFor the agent.\n');
  });

  it('keeps trying while the original is missing and an edit is waiting', async () => {
    const { copy } = await openInView();
    fs.rmSync(spec);
    fs.writeFileSync(copy, '# Spec\n\nStill here.\n');
    closeView();
    vi.advanceTimersByTime(POLL_MS * 3);
    expect(vi.getTimerCount()).toBe(1);
    fs.writeFileSync(spec, '# Spec\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(spec)).toBe('# Spec\n\nStill here.\n');
  });

  it('runs no timer for an original whose folder is gone, when no edit is waiting', async () => {
    const { copy } = await openInView();
    fs.rmSync(path.dirname(spec), { recursive: true });
    closeView();
    await eventually(() => expect(vi.getTimerCount()).toBe(0));
    expect(read(copy)).toBe('# Spec\n');
  });

  it('keeps polling where files cannot be watched', async () => {
    const { copy } = await openInView();
    vi.spyOn(fs, 'watch').mockImplementation(() => {
      throw new Error('ENOSPC: System limit for number of file watchers reached');
    });
    closeView();
    vi.advanceTimersByTime(POLL_MS * 3);
    fs.writeFileSync(copy, '# Spec\n\nPolled.\n');
    vi.advanceTimersByTime(POLL_MS);
    expect(read(spec)).toBe('# Spec\n\nPolled.\n');
  });
});
