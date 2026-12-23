import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import {
  closeDocumentWorkspace,
  documentStore,
  setDocumentComposerDraft,
  setDocumentSelection,
  openDocumentFile,
  openDocumentWorkspace,
  loadDocumentAnnotations,
  refreshDocumentSnapshot,
  updateDocumentAnnotationText,
} from './store';
import { refreshHistory } from './history-selection';
import { IPC } from '../../electron/ipc/channels';
import * as ipc from '../lib/ipc';
import { createRenderedBlocks } from './use-blocks';
import { createTask, uncollapseTask } from '../store/tasks';
import { createTerminal } from '../store/terminals';
import { setActiveTask } from '../store/navigation';
import type { Task } from '../store/types';
import { clearAgentActivity } from '../store/taskStatus';

vi.mock('./use-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./use-blocks')>()),
  createRenderedBlocks: vi.fn(
    (await importOriginal<typeof import('./use-blocks')>()).createRenderedBlocks,
  ),
}));

const { openInEditor, revealItemInDir } = vi.hoisted(() => ({
  openInEditor: vi.fn(() => Promise.resolve()),
  revealItemInDir: vi.fn(() => Promise.resolve()),
}));

vi.mock('../lib/shell', () => ({ openInEditor, revealItemInDir }));
vi.mock('../lib/platform', () => ({
  isMac: false,
  windowChromeTopInset: 34,
  mod: 'Ctrl',
  alt: 'Alt',
}));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  // The column around the panel does this in the app.
  closeDocumentWorkspace();
  for (const id of Object.keys(store.agents)) clearAgentActivity(id);
  document.body.replaceChildren();
  setStore({
    projects: [],
    activeDocumentProjectId: null,
    editorCommand: '',
    documentFullWidth: false,
    documentWorkspacesEnabled: false,
    focusMode: false,
    tasks: {},
    agents: {},
    terminals: {},
    taskOrder: [],
    collapsedTaskOrder: [],
    activeTaskId: null,
    activeAgentId: null,
    panelUserSize: {},
  });
  setDocumentComposerDraft(null);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

/**
 * A Markdown document opens in the live editor; the read view (passage tools,
 * block handles) belongs to other text files and pages, which these tests use.
 */
function openWorkspace(documentPath = 'notes.md'): HTMLElement {
  setStore({
    projects: [
      {
        id: 'docs',
        name: 'Release notes',
        path: '/projects/release',
        color: '',
        kind: 'document',
        documentPath,
      },
    ],
    activeDocumentProjectId: 'docs',
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <DocumentWorkspacePanel />, host));
  return host;
}

/** Selects the text of one block the way dragging across it would. */
function selectText(host: HTMLElement, index: number): void {
  const target = host.querySelector(`[data-block-index="${index}"] > div`);
  if (!target) throw new Error('No paragraph to select');
  const range = document.createRange();
  range.selectNodeContents(target);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  window.getSelection()?.removeAllRanges();
}

function button(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) ?? null
  );
}

function openMore(host: HTMLElement) {
  const trigger = host.querySelector<HTMLButtonElement>('.docws-header [aria-label="More"]');
  if (!trigger) throw new Error('Missing More button');
  trigger.click();
  return trigger;
}

/** Compare agents' proposals now lives in the header's More menu. */
function compareProposals(host: HTMLElement) {
  openMore(host);
  const item = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.trim().startsWith("Compare agents' proposals"),
  );
  if (!item) throw new Error('Missing Compare item');
  item.click();
}

/** An action of the toolbar over the selected passage. */
function blockAction(kind: 'note' | 'ask'): HTMLButtonElement | null {
  return document.querySelector(`.docws-block-action[data-kind="${kind}"]`);
}

describe('DocumentWorkspacePanel', () => {
  it('opens More with native controls, and closes it with Escape back to its trigger', async () => {
    const host = openWorkspace();
    expect(host.querySelector('[aria-label="Document zoom"]')).toBeNull();
    const trigger = openMore(host);
    const panel = host.querySelector<HTMLElement>('[role="dialog"][aria-label="More"]');
    expect(trigger.getAttribute('aria-controls')).toBe(panel?.id);
    expect(host.querySelector('[aria-label="Document zoom"]')).not.toBeNull();
    await vi.waitFor(() => expect(panel?.contains(document.activeElement)).toBe(true));
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(host.querySelector('[aria-label="Document zoom"]')).toBeNull();
  });

  it('focuses the document from its header and returns to tiling without closing it', () => {
    const host = openWorkspace();
    openMore(host);
    const focus = host.querySelector<HTMLInputElement>('input[aria-label="Full page"]');
    expect(focus?.checked).toBe(false);
    focus?.click();
    expect(store.focusMode).toBe(true);
    expect(store.activeTaskId).toBe('doc-agent-docs');
    expect(focus?.checked).toBe(true);
    focus?.click();
    expect(store.focusMode).toBe(false);
    expect(store.activeDocumentProjectId).toBe('docs');
  });

  it('opens the file list from the current document path', () => {
    const host = openWorkspace();
    const path = host.querySelector<HTMLButtonElement>('[aria-label="Switch document: notes.md"]');
    expect(path?.textContent).toContain('notes.md');
    path?.click();
    expect(host.querySelector('[aria-label="Project files"]')).not.toBeNull();
    path?.click();
    expect(host.querySelector('[aria-label="Project files"]')).toBeNull();
  });

  it('marks its column while the document agent needs the user, so that it is never dimmed', () => {
    const host = openWorkspace();
    const column = host.querySelector('.task-column');
    expect(column?.classList.contains('needs-user')).toBe(false);
    setStore('tasks', {
      'doc-agent-docs': {
        id: 'doc-agent-docs',
        name: 'Release notes',
        projectId: 'docs',
        branchName: '',
        worktreePath: '/projects/release',
        agentIds: ['agent-1'],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'none',
      },
    });
    setStore('agents', {
      'agent-1': {
        id: 'agent-1',
        taskId: 'doc-agent-docs',
        def: {
          id: 'claude',
          name: 'Claude',
          command: 'claude',
          args: [],
          resume_args: [],
          skip_permissions_args: [],
          description: '',
        },
        resumed: false,
        status: 'exited',
        exitCode: 1,
        signal: null,
        lastOutput: [],
        generation: 0,
      },
    });
    expect(column?.classList.contains('needs-user')).toBe(true);
  });

  it('stacks the document above the agent in a narrow panel', () => {
    const host = openWorkspace();
    expect(host.querySelector('.docws-body .resize-handle-v')).not.toBeNull();
    expect(host.querySelector('.docws-body .resize-handle-h')).toBeNull();
  });

  it('refocuses the open document without replacing its draft', async () => {
    vi.spyOn(ipc, 'invoke').mockResolvedValue([]);
    openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    setDocumentComposerDraft({ text: 'Keep my draft' });
    setStore('activeTaskId', 'other');
    await openDocumentWorkspace('docs');
    expect(store.activeTaskId).toBe('doc-agent-docs');
    expect(documentStore.composerDraft?.text).toBe('Keep my draft');
  });
  it('bounds the composer to the document pane and remeasures on pane resize', async () => {
    let reflow: (() => void) | undefined;
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          reflow ??= callback;
        }
        observe = observe;
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
        channel === IPC.ReadDocument ? { content: '# Notes', missing: false } : [],
      );
      const host = openWorkspace('notes.txt');
      setStore('documentWorkspacesEnabled', true);
      await openDocumentWorkspace('docs');
      compareProposals(host);
      const main = host.querySelector<HTMLElement>('.docws-doc-main');
      const scroll = host.querySelector<HTMLElement>('.docws-scroll');
      if (!main || !scroll) throw new Error('Document pane did not mount');
      vi.spyOn(main, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 200 } as DOMRect);
      vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue({ top: 50 } as DOMRect);
      expect(observe).toHaveBeenCalledWith(main);
      expect(observe).toHaveBeenCalledWith(scroll);
      reflow?.();
      expect(
        host
          .querySelector<HTMLElement>('.docws-composer-layer')
          ?.style.getPropertyValue('--docws-composer-space'),
      ).toBe('134px');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['select', 'restore', 'create', 'terminal'] as const)(
    'keeps the document open when navigating via %s',
    async (action) => {
      vi.spyOn(ipc, 'invoke').mockResolvedValue(undefined);
      const task: Task = {
        id: 'code-task',
        projectId: 'code',
        name: 'Coding',
        branchName: '',
        worktreePath: '/code',
        gitIsolation: 'none',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        collapsed: action === 'restore',
      };
      setStore({ tasks: { [task.id]: task }, activeTaskId: null });
      openWorkspace();
      setStore('projects', (projects) => [
        ...projects,
        {
          id: 'code',
          name: 'Code',
          path: '/code',
          color: '',
        },
      ]);
      expect(store.activeDocumentProjectId).toBe('docs');
      if (action === 'select') setActiveTask(task.id);
      else if (action === 'restore') uncollapseTask(task.id);
      else if (action === 'terminal') createTerminal();
      else
        await createTask({
          name: 'New coding task',
          projectId: 'code',
          gitIsolation: 'none',
          baseBranch: '',
          agentDef: {
            id: 'test',
            name: 'Test',
            command: 'test',
            args: [],
            resume_args: [],
            skip_permissions_args: [],
            description: '',
          },
        });
      expect(store.activeDocumentProjectId).toBe('docs');
      expect(store.activeTaskId).not.toBeNull();
    },
  );

  it('zooms the preview independently and remembers the scale when reopened', () => {
    const host = openWorkspace();
    // The rail is there once its panel is open.
    setStore('projects', 0, 'documentPanelCollapsed', false);
    openMore(host);
    const zoomIn = host.querySelector<HTMLButtonElement>('[aria-label="Zoom in document"]');
    const reset = host.querySelector<HTMLButtonElement>('[aria-label="Reset document zoom"]');
    expect(zoomIn).not.toBeNull();
    zoomIn?.click();
    expect(reset?.textContent).toBe('110%');
    expect(host.querySelector<HTMLElement>('.docws-doc')?.style.zoom).toBe('1.1');
    expect(host.querySelector<HTMLElement>('.docws-rail')?.style.zoom).toBe('');

    disposers.pop()?.();
    const reopened = document.createElement('div');
    document.body.append(reopened);
    disposers.push(render(() => <DocumentWorkspacePanel />, reopened));
    openMore(reopened);
    expect(reopened.querySelector('[aria-label="Reset document zoom"]')?.textContent).toBe('110%');
    for (let i = 0; i < 20; i++)
      reopened.querySelector<HTMLButtonElement>('[aria-label="Zoom out document"]')?.click();
    expect(
      reopened.querySelector<HTMLButtonElement>('[aria-label="Zoom out document"]')?.disabled,
    ).toBe(true);
    expect(reopened.querySelector('[aria-label="Reset document zoom"]')?.textContent).toBe('50%');
    reopened.querySelector<HTMLButtonElement>('[aria-label="Reset document zoom"]')?.click();
    expect(reopened.querySelector('[aria-label="Reset document zoom"]')?.textContent).toBe('100%');
  });

  it('offers Full width for Markdown only, since an HTML page already fills the column', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: '<!doctype html><html><body><h1>Guide</h1></body></html>', missing: false }
        : [],
    );
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('.docws-page')).not.toBeNull());
    openMore(host);
    expect(host.querySelector('[aria-label="Document zoom"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Full width"]')).toBeNull();
    expect(button(host, 'Edit block')).toBeNull();
  });

  it("contains an HTML page on a frame outside the reach of the page's CSS", async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: '<!doctype html><html><body><h1>Guide</h1></body></html>', missing: false }
        : [],
    );
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-page]')).not.toBeNull());
    // The page's CSS is scoped to [data-page]; the stylesheet contains its parent.
    expect(host.querySelector('[data-page]')?.parentElement?.className).toBe('docws-page-frame');
  });

  it('opens a file a quick edit links to from beside its original', async () => {
    const page =
      '<!doctype html><html><body><p>See <a href="plan/q3.md">the plan</a>.</p></body></html>';
    const invoke = vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument) return { content: page, missing: false };
      if (channel === IPC.OpenQuickEdit)
        return {
          projectRoot: '/data/quick-edits/q3',
          documentPath: 'q3.md',
          sourcePath: '/work/app/docs/plan/q3.md',
          created: true,
        };
      return [];
    });
    const host = openWorkspace('page.html');
    setStore('projects', 0, { quickEditSource: '/work/app/docs/page.html' });
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    const link = await vi.waitFor(() => {
      const found = host.querySelector<HTMLAnchorElement>('[data-page] a');
      if (!found) throw new Error('The page has not rendered yet');
      return found;
    });
    link.click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(IPC.OpenQuickEdit, {
        sourcePath: '/work/app/docs/plan/q3.md',
        create: false,
      }),
    );
  });

  it('stays put on a quick edit linking to a heading of its own file', async () => {
    const page =
      '<!doctype html><html><body><p><a href="page.html#end">Down</a></p><h2 id="end">End</h2></body></html>';
    const invoke = vi
      .spyOn(ipc, 'invoke')
      .mockImplementation(async (channel) =>
        channel === IPC.ReadDocument ? { content: page, missing: false } : [],
      );
    const host = openWorkspace('page.html');
    setStore('projects', 0, { quickEditSource: '/work/app/docs/page.html' });
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    const link = await vi.waitFor(() => {
      const found = host.querySelector<HTMLAnchorElement>('[data-page] a');
      if (!found) throw new Error('The page has not rendered yet');
      return found;
    });
    // Opening synced the copy once already; the link must not open it again.
    const opens = () => invoke.mock.calls.filter(([channel]) => channel === IPC.OpenQuickEdit);
    const before = opens().length;
    link.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(opens()).toHaveLength(before);
  });

  it('gives an HTML page no Edit switch, and shows its source from More and back', async () => {
    const html = '<!doctype html>\n<html>\n<body>\n<p>One.</p>\n</body>\n</html>\n';
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument ? { content: html, missing: false } : [],
    );
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('.docws-page')).not.toBeNull());
    expect(host.querySelector('[aria-label="Edit"]')).toBeNull();
    expect(host.querySelector('.docws-section-btn, .docws-passage-btn')).toBeNull();

    openMore(host);
    button(host, 'View source')?.click();
    await vi.waitFor(() => expect(host.querySelector('.docws-source')?.textContent).toBe(html));
    expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(true);

    openMore(host);
    button(host, 'View page')?.click();
    await vi.waitFor(() => expect(host.querySelector('.docws-source')).toBeNull());
    expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(false);
  });

  it('uses the entire title-bar background as the window drag region', () => {
    setStore({
      projects: [
        {
          id: 'docs',
          name: 'Release notes',
          path: '/projects/release',
          color: '',
          kind: 'document',
          documentPath: 'notes.md',
        },
      ],
      activeDocumentProjectId: 'docs',
    });
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));

    const header = host.querySelector<HTMLElement>('.docws-header');

    expect(header?.hasAttribute('data-tauri-drag-region')).toBe(true);
  });

  it('keeps the document actions in the header, one bar with the window controls', () => {
    const host = openWorkspace();
    const header = host.querySelector('.docws-header');
    expect(header?.querySelector('.docws-toolbar')).not.toBeNull();
    expect(host.querySelectorAll('.docws-toolbar')).toHaveLength(1);
    expect(button(host, 'Hide panel')).toBeNull();
    expect(header?.querySelector('[aria-label="Close document workspace"]')).toBeNull();
    header?.querySelector<HTMLButtonElement>('[aria-label="Minimize document workspace"]')?.click();
    expect(store.activeDocumentProjectId).toBeNull();
  });

  it('offers Comment and Ask on the selected passage', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: 'First paragraph.\n', missing: false, dirty: false }
        : [],
    );
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"]')).not.toBeNull());
    expect(button(host, 'Ask')).toBeNull();
    expect(button(host, 'Comment')).toBeNull();
    selectText(host, 0);
    expect(blockAction('note')).not.toBeNull();
    expect(blockAction('ask')).not.toBeNull();
    expect(document.querySelector('.docws-block-action[data-kind="question"]')).toBeNull();
    expect(document.querySelector('.docws-block-action[data-kind="proposals"]')).toBeNull();
    // Ask lives on the passage alone: no box for questions waits at the foot.
    expect(host.querySelector('[aria-label="Question"]')).toBeNull();

    blockAction('ask')?.click();
    expect(documentStore.composerDraft?.mode).toBe('question');
    const ask = host.querySelector('[role="dialog"][aria-label="Ask about this passage"]');
    expect(ask?.textContent).toContain('First paragraph.');
  });

  it('has no Edit switch or margin handles, and a selection still picks a passage', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: '# Title\n\nFirst paragraph.\n', missing: false, dirty: false }
        : [],
    );
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="1"]')).not.toBeNull());
    expect(host.querySelector('[aria-label="Edit"]')).toBeNull();
    expect(host.querySelectorAll('.docws-section-btn, .docws-passage-btn')).toHaveLength(0);
    selectText(host, 1);
    expect(documentStore.selection?.startBlock).toBe(1);
  });

  it('comments on or asks about a selected passage from the keyboard', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: 'First paragraph.\n', missing: false, dirty: false }
        : [],
    );
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"]')).not.toBeNull());
    const key = (k: string, init: KeyboardEventInit = {}) => {
      const press = new KeyboardEvent('keydown', {
        key: k,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      // A click or a closed editor leaves the focus on the workspace itself.
      host.querySelector<HTMLElement>('.docws-workspace')?.dispatchEvent(press);
      return press;
    };
    // Nothing selected, nothing to act on: the keys stay ordinary keys.
    expect(key('c').defaultPrevented).toBe(false);
    selectText(host, 0);
    expect(key('c', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(documentStore.composerDraft).toBeNull();

    expect(key('c').defaultPrevented).toBe(true);
    expect(documentStore.composerDraft?.mode).toBe('note');
    setDocumentComposerDraft(null);
    // A opens the question box on the passage.
    expect(key('a').defaultPrevented).toBe(true);
    expect(documentStore.composerDraft?.mode).toBe('question');
    expect(
      host.querySelector('[role="dialog"][aria-label="Ask about this passage"]')?.textContent,
    ).toContain('First paragraph.');
    expect(blockAction('note')?.getAttribute('aria-keyshortcuts')).toBe('C');
  });

  it('leaves the passage keys to a focused link', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? {
            content: 'First [link](https://example.com) paragraph.\n',
            missing: false,
            dirty: false,
          }
        : [],
    );
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"] a')).not.toBeNull());
    const press = (target: Element | null) => {
      const e = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true });
      target?.dispatchEvent(e);
      return e.defaultPrevented;
    };
    selectText(host, 0);

    // A link or button in the page has the key while it has the focus.
    expect(press(host.querySelector('[data-block-index="0"] a'))).toBe(false);
    expect(documentStore.composerDraft).toBeNull();
    // The prose around it does not; Chromium can focus the scroller itself.
    expect(press(host.querySelector('[data-block-index="0"] > div'))).toBe(true);
    expect(documentStore.composerDraft?.mode).toBe('note');
  });

  it('leaves the focus alone on a re-render after the opening press became a drag', async () => {
    let content = 'First paragraph.\n';
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument ? { content, missing: false, dirty: false } : [],
    );
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"]')).not.toBeNull());
    const el = host.querySelector('[data-block-index="0"] > div');
    for (const detail of [1, 2]) {
      el?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // The press ends in a drop, without a release: the editor never takes the focus.
    document.dispatchEvent(new Event('dragend'));
    await vi.waitFor(() => expect(host.querySelector('.cm-content')).not.toBeNull());
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    elsewhere.focus();

    content = 'First paragraph.\n\nSecond paragraph.\n';
    await refreshDocumentSnapshot();
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="1"]')).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('leaves focus where a click put it when that click closes a comment', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) =>
      channel === IPC.ReadDocument
        ? { content: 'First paragraph.\n', missing: false, dirty: false }
        : [],
    );
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"]')).not.toBeNull());
    const field = document.createElement('input');
    document.body.append(field);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    // A click on something focusable keeps the focus it gives.
    selectText(host, 0);
    blockAction('note')?.click();
    await nextFrame();
    field.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    field.focus();
    await nextFrame();
    expect(documentStore.composerDraft).toBeNull();
    expect(document.activeElement).toBe(field);

    // A click on plain prose gives none, so focus lands on the More menu.
    selectText(host, 0);
    blockAction('note')?.click();
    await nextFrame();
    (document.activeElement as HTMLElement | null)?.blur();
    host
      .querySelector('[data-block-index="0"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextFrame();
    expect(document.activeElement).toBe(
      document.querySelector('.docws-header [aria-label="More"]'),
    );
  });

  it('hides a resolved comment from the Comments list, with no filter to reveal it', async () => {
    const note = (id: string, resolved: boolean) => ({
      id,
      kind: 'note',
      anchor: {
        path: 'notes.md',
        baseSha: 'abc',
        startLine: 1,
        endLine: 1,
        quote: 'First paragraph.',
        prefix: '',
        suffix: '',
      },
      text: `Comment ${id}`,
      createdAt: '2026-10-15T00:00:00.000Z',
      updatedAt: '2026-10-15T00:00:00.000Z',
      resolved,
    });
    const notes = [note('a', false), note('b', true)];
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument)
        return { content: 'First paragraph.\n', missing: false, dirty: false };
      if (channel === IPC.ListDocumentAnnotations) return notes;
      return [];
    });
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]')?.click();
    const list = () => host.querySelector('[aria-label="Document comments"]');
    await vi.waitFor(() => expect(list()?.textContent).toContain('Comment a'));
    expect(list()?.textContent).not.toContain('Comment b');
    expect(list()?.textContent).not.toContain('Show resolved');
  });
  it('announces loading to screen readers without a chip in the header', async () => {
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    const opening = openDocumentWorkspace('docs');
    const status = host.querySelector('.docws-header [role="status"]');
    expect(status?.textContent).toBe('Loading document…');
    await opening;
    expect(status?.textContent).toBe('');
  });

  it('renders as a task workspace region, leaving app navigation available', () => {
    const host = openWorkspace();
    const workspace = host.querySelector('[aria-label="Document workspace"]');
    expect(workspace?.getAttribute('role')).toBe('region');
    expect(workspace?.hasAttribute('aria-modal')).toBe(false);
  });

  it('opens the project folder in the file manager from More', () => {
    const host = openWorkspace();
    openMore(host);
    const open = host.querySelector<HTMLButtonElement>(
      'button[title="Open the folder /projects/release in the file manager"]',
    );
    open?.click();
    expect(revealItemInDir).toHaveBeenCalledWith('/projects/release');
  });

  it('keeps the composer away until there is something to compose', () => {
    const host = openWorkspace();
    expect(host.querySelector('.docws-composer')).toBeNull();

    compareProposals(host);

    expect(documentStore.composerDraft).toMatchObject({ text: '', mode: 'proposals' });
    expect(host.querySelector('.docws-header [aria-label="More"]')).not.toBeNull();
  });

  it.each([
    ['a text file', 'notes.txt', 'First paragraph.\n\nSecond paragraph.\n', 'First paragraph.'],
    [
      'an HTML page',
      'page.html',
      '<!doctype html>\n<html>\n<body>\n<p>First paragraph.</p>\n<p>Second paragraph.</p>\n</body>\n</html>\n',
      // A page's passage is quoted as its source.
      '<p>First paragraph.</p>',
    ],
  ])(
    'keeps a pinned note open on %s while its comment is saved',
    async (_, path, content, quote) => {
      const saved = {
        id: 'n1',
        kind: 'note' as const,
        anchor: {
          path,
          baseSha: null,
          startLine: 1,
          endLine: 1,
          quote,
          prefix: '',
          suffix: '',
        },
        text: 'Check this.',
        createdAt: '2026-01-01T10:00:00Z',
        updatedAt: '2026-01-01T10:00:00Z',
        resolved: false,
      };
      vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, args) => {
        if (channel === IPC.ReadDocument) return { content, missing: false, dirty: false };
        if (channel === IPC.ListDocumentAnnotations) return [saved];
        if (channel === IPC.SaveDocumentAnnotation) return args?.annotation;
        return [];
      });
      const host = openWorkspace(path);
      setStore('documentWorkspacesEnabled', true);
      await openDocumentWorkspace('docs');
      await loadDocumentAnnotations();
      const symbol = await vi.waitFor(() => {
        const found = host.querySelector<HTMLButtonElement>('.docws-marker-btn');
        if (!found) throw new Error('No symbol for the note');
        return found;
      });
      symbol.click();
      expect(symbol.getAttribute('aria-expanded')).toBe('true');

      expect(await updateDocumentAnnotationText('n1', 'Check this twice.')).toBe(true);

      await vi.waitFor(() =>
        expect(document.querySelector('.docws-marker-pop .docws-bubble-text')?.textContent).toBe(
          'Check this twice.',
        ),
      );
      expect(host.querySelector('.docws-marker-btn')?.getAttribute('aria-expanded')).toBe('true');
    },
  );

  it('selects without opening a composer, then saves a comment on the same passage and lists it', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, args) => {
      if (channel === IPC.ReadDocument)
        return { content: 'First paragraph.\n\nSecond paragraph.\n', missing: false, dirty: false };
      if (channel === IPC.SaveDocumentAnnotation) return args?.annotation;
      return [];
    });
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="0"]')).not.toBeNull());
    // A plain click picks nothing; a text selection does.
    host
      .querySelector('[data-block-index="0"]')
      ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(documentStore.selection).toBeNull();
    selectText(host, 0);
    expect(documentStore.selection?.startBlock).toBe(0);
    expect(host.querySelector('.docws-composer')).toBeNull();
    blockAction('note')?.click();
    const box = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
    if (!box) throw new Error('No comment composer');
    box.value = 'Check this assumption.';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    host
      .querySelector('[data-block-index="1"]')
      ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    host
      .querySelector('.docws-scroll')
      ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(documentStore.selection?.startBlock).toBe(0);
    // A file update invalidates the old range, but must not strand this draft.
    setDocumentSelection(null);
    expect(box.value).toBe('Check this assumption.');
    expect(host.textContent).toContain('Select a passage in the document to attach this draft.');
    box.dispatchEvent(new FocusEvent('blur'));
    expect(documentStore.annotations).toHaveLength(0);
    selectText(host, 0);
    expect(documentStore.selection?.startBlock).toBe(0);
    box.dispatchEvent(new FocusEvent('blur'));
    await vi.waitFor(() => expect(documentStore.annotations).toHaveLength(1));
    expect(documentStore.annotations[0].anchor.quote).toContain('First paragraph.');
    expect(host.querySelector('.docws-composer')).toBeNull();
    // The comments live in the side panel, which the Comments toggle opens.
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]')?.click();
    expect(host.querySelector('[aria-label="Document comments"]')?.textContent).toContain(
      'Check this assumption.',
    );
    expect(store.projects[0].documentPanelCollapsed).toBe(false);
  });

  /**
   * Two paragraphs whose comment saves are held open, for the hand-off between
   * a comment still saving and the next one: `type` writes in the open comment,
   * `commentOn` starts one on a paragraph.
   */
  async function twoParagraphsHeldSave(save: () => Promise<unknown>) {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument)
        return { content: 'First paragraph.\n\nSecond paragraph.\n', missing: false, dirty: false };
      if (channel === IPC.SaveDocumentAnnotation) return save();
      return [];
    });
    const host = openWorkspace('notes.txt');
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    await vi.waitFor(() => expect(host.querySelector('[data-block-index="1"]')).not.toBeNull());
    const type = (text: string) => {
      const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
      if (!field) throw new Error('No comment field');
      field.value = text;
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    };
    // The press on the next paragraph puts the open comment away, saving it behind.
    const commentOn = (index: number) => {
      host
        .querySelector(`[data-block-index="${index}"]`)
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      selectText(host, index);
      blockAction('note')?.click();
    };
    return { type, commentOn };
  }

  it('opens the next comment at once, while the first still saves', async () => {
    let landSave: (() => void) | undefined;
    const { type, commentOn } = await twoParagraphsHeldSave(async () => {
      await new Promise<void>((resolve) => (landSave = resolve));
      return documentStore.composerDraft === null ? undefined : null;
    });
    // A save left hanging would hold later tests' comments open.
    onTestFinished(() => landSave?.());
    commentOn(0);
    type('First comment.');
    commentOn(1);
    // Opens without waiting for the first comment's save, which is still out.
    await vi.waitFor(() => expect(documentStore.selection?.startBlock).toBe(1));
    expect(landSave).toBeDefined();
    expect(documentStore.composerDraft?.mode).toBe('note');
    expect(documentStore.composerDraft?.text).toBe('');
  });

  it('hands a comment whose save failed behind it to the empty one that replaced it', async () => {
    let failSave: ((err: Error) => void) | undefined;
    const { type, commentOn } = await twoParagraphsHeldSave(
      () => new Promise((_, reject) => (failSave = reject)),
    );
    onTestFinished(() => failSave?.(new Error('done')));
    commentOn(0);
    type('First comment.');
    commentOn(1);
    await vi.waitFor(() => expect(documentStore.selection?.startBlock).toBe(1));
    expect(documentStore.composerDraft?.text).toBe('');

    failSave?.(new Error('Disk full'));
    await vi.waitFor(() => expect(documentStore.composerDraft?.text).toBe('First comment.'));
    expect(documentStore.composerDraft?.noteSaveStatus).toBe('error');
    // Back on the passage it was written about, so Retry saves it there.
    expect(documentStore.selection?.startBlock).toBe(0);
    // Its backup would otherwise come back in the tests after this one.
    const open = documentStore.composerDraft;
    if (open) setDocumentComposerDraft({ ...open, text: '' });
  });

  it('keeps a failed comment for later when the next one already has text', async () => {
    let failSave: ((err: Error) => void) | undefined;
    const { type, commentOn } = await twoParagraphsHeldSave(
      () => new Promise((_, reject) => (failSave = reject)),
    );
    onTestFinished(() => failSave?.(new Error('done')));
    commentOn(0);
    type('First comment.');
    commentOn(1);
    await vi.waitFor(() => expect(documentStore.selection?.startBlock).toBe(1));
    type('Second');
    failSave?.(new Error('Disk full'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The comment being written keeps its own text.
    expect(documentStore.composerDraft?.text).toBe('Second');

    // Given up, the second makes way; the next comment brings the failed one back.
    type('');
    setDocumentComposerDraft(null);
    commentOn(1);
    await vi.waitFor(() => expect(documentStore.composerDraft?.text).toBe('First comment.'));
    expect(documentStore.composerDraft?.noteSaveStatus).toBe('error');
    expect(documentStore.selection?.startBlock).toBe(0);
    const open = documentStore.composerDraft;
    if (open) setDocumentComposerDraft({ ...open, text: '' });
  });

  it('lets the document take the full width of the pane', () => {
    const host = openWorkspace();
    openMore(host);
    const toggle = host.querySelector<HTMLInputElement>('[aria-label="Full width"]');
    expect(toggle?.checked).toBe(false);
    expect(host.querySelector('.docws-doc')?.classList.contains('is-full-width')).toBe(false);

    toggle?.click();

    expect(store.documentFullWidth).toBe(true);
    expect(toggle?.checked).toBe(true);
    expect(host.querySelector('.docws-doc')?.classList.contains('is-full-width')).toBe(true);
  });

  it('places the side panel to the right in a wide panel', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    setStore({
      projects: [
        {
          id: 'docs',
          name: 'Release notes',
          path: '/projects/release',
          color: '',
          kind: 'document',
          documentPath: 'notes.md',
        },
      ],
      activeDocumentProjectId: 'docs',
    });
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));

    expect(host.querySelector('.docws-body .resize-handle-h')).not.toBeNull();
    expect(host.querySelector('.docws-body .resize-handle-v')).toBeNull();
    const rail = host.querySelector<HTMLElement>('.docws-rail');
    expect(rail?.parentElement?.style.width).toBe('360px');
    expect(rail?.querySelector('[role="tab"]')).toBeNull();
    expect(rail?.querySelector('[aria-label="Project files"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]')?.click();

    expect(rail?.querySelector('[aria-label="Document comments"]')).not.toBeNull();
  });

  it('remembers a collapsed rail without remounting the agent or losing its width', () => {
    const host = openWorkspace();
    const rail = host.querySelector('.docws-rail');
    expect(host.querySelector('.docws-split')?.classList.contains('is-rail-collapsed')).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="terminal"]')?.click();
    expect(store.projects[0].documentPanelCollapsed).toBe(false);
    expect(host.querySelector('.docws-split')?.classList.contains('is-rail-collapsed')).toBe(false);
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="terminal"]')?.click();
    expect(store.projects[0].documentPanelCollapsed).toBe(true);
    expect(host.querySelector('.docws-rail')).toBe(rail);
    expect(host.querySelector('.docws-rail')).toBe(rail);
  });

  it('restores the agent column width without treating the former bottom-panel height as a width', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    setStore('panelUserSize', { 'docws-task:rail': 240 });
    const host = openWorkspace();
    const rail = host.querySelector<HTMLElement>('.docws-rail');
    expect(rail?.parentElement?.style.width).toBe('360px');
    setStore('panelUserSize', 'docws:rail', 500);
    expect(rail?.parentElement?.style.width).toBe('500px');
  });

  it('opens History in the side panel, and closes it from the same toggle', () => {
    const host = openWorkspace();
    const history = host.querySelector<HTMLButtonElement>('[data-rail-toggle="history"]');
    history?.focus();
    history?.click();
    expect(history?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[aria-label="History"]')).not.toBeNull();
    expect(documentStore.view).toBe('document');
    history?.click();
    expect(history?.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(history);
  });

  it('switches the side panel between its three views from the header toggles', () => {
    const host = openWorkspace();
    const toggle = (tab: string) =>
      host.querySelector<HTMLButtonElement>(`[data-rail-toggle="${tab}"]`);
    const pressed = () =>
      ['comments', 'terminal', 'history'].filter(
        (tab) => toggle(tab)?.getAttribute('aria-pressed') === 'true',
      );
    expect(pressed()).toEqual([]);
    expect(store.projects[0].documentPanelCollapsed).not.toBe(false);

    toggle('comments')?.click();
    expect(pressed()).toEqual(['comments']);
    expect(store.projects[0].documentPanelCollapsed).toBe(false);

    toggle('history')?.click();
    expect(pressed()).toEqual(['history']);

    toggle('history')?.click();
    expect(pressed()).toEqual([]);
    expect(store.projects[0].documentPanelCollapsed).toBe(true);
  });

  it('closes the side panel with Escape and returns focus to its toggle', () => {
    const host = openWorkspace();
    const comments = host.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]');
    comments?.click();
    const list = host.querySelector<HTMLElement>('[aria-label="Document comments"]');
    expect(list).not.toBeNull();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    list?.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
    expect(comments?.getAttribute('aria-pressed')).toBe('false');
    expect(store.projects[0].documentPanelCollapsed).toBe(true);
    expect(document.activeElement).toBe(comments);
  });

  it("shows a version's changes in place of the document, and selecting it again returns", async () => {
    const entry = {
      sha: 'abc1234',
      shortSha: 'abc1234',
      subject: 'Tighten the plan',
      body: '',
      author: 'Writer',
      timestamp: 0,
      trailers: {},
      manual: true,
    };
    let history: (typeof entry)[] | null = [entry];
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument) return { content: '# Notes', missing: false };
      if (channel === IPC.GetDocumentHistory) {
        if (!history) throw new Error('Cannot read history');
        return history;
      }
      if (channel === IPC.GetDocumentDiff) return '';
      return [];
    });
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="history"]')?.click();
    const option = () => host.querySelector<HTMLElement>('[role="option"]');
    await vi.waitFor(() => expect(option()?.textContent).toContain('Tighten the plan'));

    option()?.click();

    await vi.waitFor(() => expect(host.querySelector('.docws-version-main')).not.toBeNull());
    expect(host.querySelector('.docws-doc-main')).toBeNull();

    // A refresh of the same list keeps its rows in place, so a click cannot miss.
    refreshHistory();
    expect(option()?.getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).not.toContain('Loading versions');
    await vi.waitFor(() => expect(option()?.getAttribute('aria-selected')).toBe('true'));
    option()?.click();
    expect(host.querySelector('.docws-version-main')).toBeNull();
    option()?.click();
    await vi.waitFor(() => expect(host.querySelector('.docws-version-main')).not.toBeNull());
    history = [];
    refreshHistory();
    await vi.waitFor(() => expect(documentStore.view).toBe('document'));
    expect(host.querySelector('.docws-version-main')).toBeNull();

    history = [entry];
    refreshHistory();
    await vi.waitFor(() => expect(option()).not.toBeNull());
    option()?.click();
    await vi.waitFor(() => expect(documentStore.view).toBe('history'));
    // A failed read says so but leaves the version being read open.
    history = null;
    refreshHistory();
    await vi.waitFor(() => expect(host.textContent).toContain('Cannot read history'));
    expect(documentStore.view).toBe('history');
    expect(option()?.getAttribute('aria-selected')).toBe('true');
  });

  it("never shows another file's versions while the next file's load", async () => {
    const entry = {
      sha: 'abc1234',
      shortSha: 'abc1234',
      subject: 'Tighten the plan',
      body: '',
      author: 'Writer',
      timestamp: 0,
      trailers: {},
      manual: true,
    };
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, args) => {
      if (channel === IPC.ReadDocument) return { content: '# Notes', missing: false };
      if (channel === IPC.GetDocumentHistory) {
        const { documentPath } = args as { documentPath: string };
        return documentPath === 'notes.md' ? [entry] : new Promise(() => {});
      }
      return [];
    });
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="history"]')?.click();
    const option = () => host.querySelector<HTMLElement>('[role="option"]');
    await vi.waitFor(() => expect(option()?.textContent).toContain('Tighten the plan'));

    void openDocumentFile('other.md');
    await vi.waitFor(() => expect(host.textContent).toContain('Loading versions'));
    expect(option()).toBeNull();
  });

  it('opens the document in the configured editor from More', () => {
    setStore({
      projects: [
        {
          id: 'docs',
          name: 'Release notes',
          path: '/projects/release',
          color: '',
          kind: 'document',
          documentPath: 'docs/notes.md',
        },
      ],
      activeDocumentProjectId: 'docs',
      editorCommand: 'code',
    });
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));

    openMore(host);
    const button = host.querySelector<HTMLButtonElement>(
      'button[title="Open docs/notes.md in code"]',
    );
    expect(button).not.toBeNull();

    button?.click();

    expect(openInEditor).toHaveBeenCalledWith('code', '/projects/release/docs/notes.md');
  });

  it('keeps the editor button visible but disabled until an editor is configured', () => {
    setStore({
      projects: [
        {
          id: 'docs',
          name: 'Release notes',
          path: '/projects/release',
          color: '',
          kind: 'document',
          documentPath: 'notes.md',
        },
      ],
      activeDocumentProjectId: 'docs',
      editorCommand: '',
    });
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));

    openMore(host);
    const button = host.querySelector<HTMLButtonElement>(
      'button[title="Configure an editor command in Settings to open notes.md"]',
    );

    expect(button?.disabled).toBe(true);
  });

  it.each([
    ['Save version now', 'commit_document_edits'],
    ['Restore last saved version…', 'discard_document_edits'],
  ])('offers %s in History, separate from disk saving', async (action, channel) => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument) {
        return {
          content: '# Notes\n\nEdited.\n',
          headSha: '1234567890abcdef',
          branch: 'main',
          dirty: true,
          missing: false,
        };
      }
      return [];
    });
    const host = openWorkspace();
    setStore('documentWorkspacesEnabled', true);
    await openDocumentWorkspace('docs');

    expect(host.textContent).not.toContain('uncommitted edits');
    host.querySelector<HTMLButtonElement>('[data-rail-toggle="history"]')?.click();
    host.querySelector<HTMLButtonElement>('[aria-label="History options"]')?.click();
    await vi.waitFor(() => expect(button(host, 'Save version now')).not.toBeNull());
    expect(button(host, 'Restore last saved version…')).not.toBeNull();
    expect(ipc.invoke).not.toHaveBeenCalledWith(channel, expect.anything());
    if (action !== 'Save version now') {
      button(host, 'Restore last saved version…')?.click();
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'This cannot be undone.',
      );
    }
    // The dialog's own button is named for what it does, not for the menu item.
    button(document.body, action === 'Save version now' ? action : 'Restore last version')?.click();

    await vi.waitFor(() =>
      expect(ipc.invoke).toHaveBeenCalledWith(channel, {
        projectRoot: '/projects/release',
      }),
    );
  });
});

it('hands the prose scroller to the renderer, which holds it steady on an edit', () => {
  const host = openWorkspace();
  const scroll = host.querySelector('.docws-scroll');

  expect(scroll).not.toBeNull();
  // The renderer anchors the reading position in whatever it is given; given
  // nothing, every document silently jumps on every edit again.
  expect(createRenderedBlocks).toHaveBeenCalled();
  const scroller = vi.mocked(createRenderedBlocks).mock.calls[0][1];
  expect(scroller?.()).toBe(scroll);
});
