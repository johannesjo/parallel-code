import { render } from 'solid-js/web';
import { Show } from 'solid-js';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { applyBlockWrite } from '../lib/canvas-blocks';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import type { CanvasWrite } from '../components/TaskCanvasEditor';
import { focusAnnotation, pointComment, setRailTab, workspaceUi } from './workspace-ui';
import { leaveVersion, selectedVersion, toggleVersion } from './history-selection';
import type { AnchorExcerpt, DocumentHistoryEntry, DocumentRunRecord } from './types';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import {
  closeDocumentWorkspace,
  documentStore,
  openDocumentFile,
  openDocumentWorkspace,
  openDocumentCompare,
  commitDocumentEdits,
  addDocumentAnnotation,
  dispatchDocumentRun,
  initDocumentListeners,
} from './store';
import { flushMarkdownEditor } from './markdown-editing';
import type { AgentDef } from '../ipc/types';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../lib/shell', () => ({ openInEditor: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock('./RightPanel', () => ({ RightPanel: () => <div /> }));

const CLAUDE: AgentDef = {
  id: 'claude-code',
  name: 'Claude Code',
  command: 'claude',
  args: [],
  resume_args: [],
  skip_permissions_args: [],
  description: '',
};

const candidate = (id: string) => ({
  id,
  label: id.toUpperCase(),
  agentId: 'claude-code',
  agentName: 'Claude Code',
  isMain: false,
  branch: `parallel-doc/${id}`,
  worktreePath: `/tmp/${id}`,
  status: 'done' as const,
  commitSha: `${id}-commit`,
  startedAt: '',
});
const RUN: DocumentRunRecord = {
  version: 1,
  id: 'run',
  documentPath: 'notes.md',
  createdAt: '',
  instruction: 'Tighten it',
  scope: { path: 'notes.md', wholeDocument: true, startLine: 1, endLine: 1, quote: '' },
  baseSha: 'abc',
  status: 'finished',
  candidates: [candidate('a'), candidate('b')],
};

let dispose: (() => void) | undefined;
let host: HTMLElement;
let files: Record<string, string>;
let dirty = false;

beforeEach(() => {
  localStorage.clear();
  dirty = false;
  files = { 'notes.md': '# Notes\n', 'other.markdown': '# Other\n', 'page.html': '<h1>HTML</h1>' };
  vi.mocked(invoke).mockClear();
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    const path = String(args?.documentPath);
    if (channel === IPC.ReadDocument)
      return {
        content: files[path] ?? '',
        missing: !(path in files),
        headSha: 'abc',
        branch: 'main',
        dirty,
      };
    if (channel === IPC.GetDocumentDiff) return '';
    if (channel === IPC.SaveDocumentAnnotation) return args?.annotation;
    if (channel === IPC.WriteDocumentBlock) {
      const write = args as unknown as CanvasWrite;
      if (write.expectedContent !== files[path]) throw new Error('Document changed on disk');
      files[path] = applyBlockWrite(files[path], write);
    }
    return [];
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
        documentPath: 'notes.md',
      },
    ],
  });
});

afterEach(() => {
  // Leaving commits asynchronously; a dirty mock must not leak into the next test.
  dirty = false;
  closeDocumentWorkspace();
  dispose?.();
  document.body.replaceChildren();
  localStorage.clear();
  setStore({
    projects: [],
    activeDocumentProjectId: null,
    documentWorkspacesEnabled: false,
    tasks: {},
    agents: {},
    activeTaskId: null,
    activeAgentId: null,
  });
  vi.restoreAllMocks();
});

async function mount() {
  await openDocumentWorkspace('docs');
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <Show when={store.activeDocumentProjectId}>
        <DocumentWorkspacePanel />
      </Show>
    ),
    host,
  );
}

function button(label: string) {
  return [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
}

async function edit(text = 'My edit\n') {
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-editor-pane .cm-content')).not.toBeNull(),
  );
  const content = host.querySelector<HTMLElement>('.docws-editor-pane .cm-content');
  const view = content && EditorView.findFromDOM(content);
  if (!view) throw new Error('Editor view is missing');
  view.dispatch({ changes: { from: 0, insert: text } });
  return view;
}

it('always edits Markdown, with no Edit, Source or Preview switch, and gives HTML none either', async () => {
  await mount();
  await edit();
  expect(button('Edit')).toBeUndefined();
  expect(button('Source')).toBeUndefined();
  expect(button('Preview')).toBeUndefined();
  await openDocumentFile('other.markdown');
  await vi.waitFor(() => expect(files['notes.md']).toContain('My edit'));
  expect(host.querySelector('.docws-editor-pane')).not.toBeNull();
  await openDocumentFile('page.html');
  await vi.waitFor(() => expect(host.querySelector('.docws-editor-pane')).toBeNull());
  expect(button('Edit')).toBeUndefined();
  expect(host.querySelector('.docws-editor-pane')).toBeNull();
});

it('keeps edits when switching files and when closing the workspace immediately', async () => {
  await mount();
  await edit('Unfinished\n');
  await openDocumentFile('other.markdown');
  await vi.waitFor(() => expect(files['notes.md']).toContain('Unfinished'));
  await openDocumentFile('notes.md');
  closeDocumentWorkspace();
  // Leaving flushes the editor, so the text lands in the file rather than a draft.
  await vi.waitFor(() => expect(files['notes.md']).toContain('Unfinished'));
  await openDocumentWorkspace('docs');
  expect(documentStore.snapshot?.content).toContain('Unfinished');
});

const commits = () =>
  vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.CommitDocumentEdits);

it('records a version when the workspace closes with uncommitted edits', async () => {
  await mount();
  dirty = true;
  closeDocumentWorkspace();
  await vi.waitFor(() => expect(commits()).toHaveLength(1));
  expect(commits()[0][1]).toEqual({ projectRoot: '/docs' });
});

it('records a version when switching documents with uncommitted edits', async () => {
  await mount();
  dirty = true;
  await openDocumentFile('other.markdown');
  await vi.waitFor(() => expect(commits()).toHaveLength(1));
});

it('leaves silently when closing or switching with nothing changed', async () => {
  await mount();
  await openDocumentFile('other.markdown');
  closeDocumentWorkspace();
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.ReadDocument).length,
    ).toBeGreaterThan(2),
  );
  // The commit is a no-op on a clean tree: nothing to announce.
  await vi.waitFor(() => expect(commits().length).toBeGreaterThan(0));
  expect(store.notification).toBeNull();
});

const ENTRY: DocumentHistoryEntry = {
  sha: 'abc1234',
  shortSha: 'abc1234',
  subject: 'Tighten the plan',
  body: '',
  author: 'Writer',
  timestamp: 0,
  trailers: {},
  manual: true,
};

it('clears the previous history detail when switching files', async () => {
  await mount();
  setRailTab('history');
  toggleVersion(ENTRY);
  await vi.waitFor(() => expect(selectedVersion()?.sha).toBe(ENTRY.sha));
  await openDocumentFile('other.markdown');
  expect(selectedVersion()).toBeNull();
  expect(documentStore.view).toBe('document');
});

it('flushes edits before opening comparison or history', async () => {
  await mount();
  await edit();
  openDocumentCompare('run');
  await vi.waitFor(() => expect(documentStore.compareRunId).toBe('run'));
  expect(files['notes.md']).toContain('My edit');
  await edit('Another edit\n');
  setRailTab('history');
  toggleVersion(ENTRY);
  await vi.waitFor(() => expect(documentStore.view).toBe('history'));
  expect(files['notes.md']).toContain('Another edit');
  leaveVersion();
});

it('hides the comparison while another task is active, and brings it back as it was', async () => {
  const original = vi.mocked(invoke).getMockImplementation();
  vi.mocked(invoke).mockImplementation(async (channel, args) =>
    channel === IPC.ListDocumentRuns ? [RUN] : original?.(channel, args),
  );
  await mount();
  await vi.waitFor(() => expect(documentStore.runs.run).toBeDefined());
  openDocumentCompare('run');
  const compare = await vi.waitFor(() => {
    const overlay = document.querySelector<HTMLElement>('.dialog-overlay');
    if (!overlay) throw new Error('Not open yet');
    return overlay;
  });
  expect(compare.hidden).toBe(false);
  const own = store.activeTaskId;
  setStore('activeTaskId', 'another');
  expect(compare.hidden).toBe(true);
  setStore('activeTaskId', own);
  expect(compare.hidden).toBe(false);
  expect(documentStore.compareRunId).toBe('run');
});

it('flushes edits before committing them, so the commit includes what is on screen', async () => {
  await mount();
  await edit('Committed edit\n');
  expect(await commitDocumentEdits()).toBe(true);
  // The editor holds the newest text until autosave fires. Committing without flushing first
  // would commit the file as it was before the user's last keystrokes.
  expect(files['notes.md']).toContain('Committed edit');
  const order = vi
    .mocked(invoke)
    .mock.calls.map(([channel]) => channel)
    .filter((channel) => channel === IPC.WriteDocumentBlock || channel === IPC.CommitDocumentEdits);
  expect(order.at(-1)).toBe(IPC.CommitDocumentEdits);
  expect(order).toContain(IPC.WriteDocumentBlock);
});

it('keeps the text and does not open a comparison against stale text on a save conflict', async () => {
  await mount();
  await edit();
  files['notes.md'] = '# Agent revision\n';
  openDocumentCompare('run');
  await vi.waitFor(() => expect(host.textContent).toContain('Document changed on disk'));
  expect(documentStore.compareRunId).toBeNull();
  expect(files['notes.md']).toBe('# Agent revision\n');
});

async function addNote(path = 'notes.md') {
  const note = await addDocumentAnnotation('note', 'A note to revisit', {
    path,
    baseSha: 'abc',
    startLine: 1,
    endLine: 1,
    quote: path === 'notes.md' ? '# Notes' : '<h1>HTML</h1>',
    prefix: '',
    suffix: '',
  });
  if (!note) throw new Error('Note was not saved');
  return note;
}

it('reveals a note without leaving the editor or losing the draft', async () => {
  await mount();
  const note = await addNote();
  const view = await edit('New text\n\n');
  focusAnnotation(note.id);
  await Promise.resolve();
  expect(host.querySelector('.docws-editor-pane.is-hidden')).toBeNull();
  expect(view.state.doc.toString()).toContain('New text');
});

it('offers a retry beside a failed save, and only then', async () => {
  await mount();
  await edit();
  // Autosave and Cmd/Ctrl+S do the saving; no button sits beside "Saved".
  expect(button('Retry save')).toBeUndefined();
  const original = vi.mocked(invoke).getMockImplementation();
  if (!original) throw new Error('No IPC mock');
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    if (channel === IPC.WriteDocumentBlock) throw new Error('Save failed');
    return original(channel, args);
  });
  openDocumentCompare('run');
  await vi.waitFor(() => expect(host.textContent).toContain('Save failed'));
  vi.mocked(invoke).mockImplementation(original);

  const retry = button('Retry save');
  expect(retry).toBeDefined();
  retry?.click();

  await vi.waitFor(() => expect(files['notes.md']).toContain('My edit'));
  await vi.waitFor(() => expect(button('Retry save')).toBeUndefined());
});

it("keeps Compare agents' proposals available while the Markdown is edited", async () => {
  await mount();
  const more = host.querySelector<HTMLButtonElement>('.docws-header [aria-label="More"]');
  more?.click();
  const compare = [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.trim().startsWith("Compare agents' proposals"),
  );
  await edit();
  // Opening it saves the text first.
  expect(compare?.disabled).toBe(false);
});

const PASSAGES = '# Notes\n\nFirst.\n\nSecond paragraph.\n';

async function addPassageNote(startLine: number, quote: string, excerpt?: AnchorExcerpt) {
  const note = await addDocumentAnnotation('note', 'Check this', {
    path: 'notes.md',
    baseSha: 'abc',
    startLine,
    endLine: startLine,
    quote,
    prefix: '',
    suffix: '',
    ...(excerpt && { excerpt }),
  });
  if (!note) throw new Error('Note was not saved');
  return note;
}

const marks = () =>
  [...host.querySelectorAll('.docws-editor-pane .cm-comment-number')].map((el) => el.textContent);

it('numbers a comment in the text as the Comments panel does, and follows edits above it', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await addPassageNote(5, 'Second paragraph.');
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  const view = await edit('Intro line\n\n');
  expect(marks()).toEqual(['1']);
  const mark = host.querySelector('.docws-editor-pane .cm-comment-mark');
  expect(mark?.textContent).toBe('Second paragraph.');
  expect(view.state.sliceDoc(0, 10)).toBe('Intro line');
});

/** The marked text of each comment in the editor, and where its mark starts. */
function markedText(view: EditorView) {
  return [...host.querySelectorAll('.docws-editor-pane .cm-comment-mark')].map((el) => ({
    text: el.textContent,
    at: view.posAtDOM(el),
  }));
}

it('marks only the words a comment was made on, and follows edits above them', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await addPassageNote(5, 'Second paragraph.', { offset: 7, text: 'paragraph' });
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  const view = await edit('Intro line\n\n');
  // "Intro line\n\n" (12) + "# Notes\n\nFirst.\n\n" (17) + "Second " (7)
  expect(markedText(view)).toEqual([{ text: 'paragraph', at: 36 }]);
});

it('marks the picked one of words that repeat in the passage', async () => {
  files['notes.md'] = '# Notes\n\nthe cat and the dog\n';
  await mount();
  await addPassageNote(3, 'the cat and the dog', { offset: 12, text: 'the' });
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  const view = await edit('');
  // "# Notes\n\n" (9) + "the cat and " (12)
  expect(markedText(view)).toEqual([{ text: 'the', at: 21 }]);
});

it('marks the whole passage once the picked words are gone from it', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await addPassageNote(5, 'Second paragraph.', { offset: 7, text: 'section' });
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  expect(markedText(await edit(''))).toEqual([{ text: 'Second paragraph.', at: 17 }]);
});

/** The text shaded as a comment's passage; marks leave the text plain otherwise. */
const lit = () =>
  [...host.querySelectorAll('.docws-editor-pane .cm-comment-mark.is-lit')].map(
    (el) => el.textContent,
  );

it('shades a passage only while its number or its comment in the panel is pointed at', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const note = await addPassageNote(5, 'Second paragraph.');
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  expect(lit()).toEqual([]);

  const number = host.querySelector('.docws-editor-pane .cm-comment-number');
  number?.dispatchEvent(new MouseEvent('mouseenter'));
  await vi.waitFor(() => expect(lit()).toEqual(['Second paragraph.']));
  number?.dispatchEvent(new MouseEvent('mouseleave'));
  await vi.waitFor(() => expect(lit()).toEqual([]));

  // The Comments panel reports the comment its pointer is on (stubbed here).
  pointComment(note.id);
  await vi.waitFor(() => expect(lit()).toEqual(['Second paragraph.']));
  pointComment(null);
  await vi.waitFor(() => expect(lit()).toEqual([]));
});

it('opens a comment in the panel when its number is clicked', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const note = await addPassageNote(5, 'Second paragraph.');
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  host
    .querySelector('.docws-editor-pane .cm-comment-number')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(workspaceUi.focusedAnnotationId).toBe(note.id);
  expect(workspaceUi.railTab).toBe('comments');
});

it('shows a comment while the pointer rests on its number, and on the preview it opened', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await addPassageNote(5, 'Second paragraph.');
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  const number = host.querySelector('.docws-editor-pane .cm-comment-number');
  const preview = () => document.querySelector('.docws-marker-pop.is-open');
  expect(preview()).toBeNull();
  number?.dispatchEvent(new MouseEvent('mouseenter'));
  await vi.waitFor(() => expect(preview()?.textContent).toContain('Check this'));
  // Crossing from the number onto the preview keeps it open.
  number?.dispatchEvent(new MouseEvent('mouseleave'));
  preview()?.dispatchEvent(new MouseEvent('mouseenter'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(preview()).not.toBeNull();
  preview()?.dispatchEvent(new MouseEvent('mouseleave'));
  await vi.waitFor(() => expect(preview()).toBeNull());
});

it('shows a comment while its number has keyboard focus', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await addPassageNote(5, 'Second paragraph.');
  await vi.waitFor(() => expect(marks()).toEqual(['1']));
  const number = host.querySelector<HTMLElement>('.docws-editor-pane .cm-comment-number');
  const preview = () => document.querySelector('.docws-marker-pop.is-open');
  number?.focus();
  await vi.waitFor(() => expect(preview()?.textContent).toContain('Check this'));
  number?.blur();
  await vi.waitFor(() => expect(preview()).toBeNull());
});

it('comments on the selected text from the keyboard, as the lines and quote it covers', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const view = await edit('');
  const from = PASSAGES.indexOf('Second');
  view.dispatch({ selection: { anchor: from, head: from + 6 } });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'm',
      code: 'KeyM',
      altKey: true,
      ctrlKey: true,
      bubbles: true,
    }),
  );
  await vi.waitFor(() => expect(documentStore.selection?.quote).toBe('Second paragraph.'));
  expect(documentStore.selection?.startLine).toBe(5);
  expect(documentStore.selection?.endLine).toBe(5);
  expect(documentStore.composerDraft?.mode).toBe('note');
});

it('saves a comment with the words picked in the editor, without the spaces around them', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const view = await edit('');
  const from = PASSAGES.indexOf(' paragraph');
  // " paragraph.\n": the line break carries the selection to the next line's start.
  view.dispatch({ selection: { anchor: from, head: PASSAGES.length } });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'm',
      code: 'KeyM',
      altKey: true,
      ctrlKey: true,
      bubbles: true,
    }),
  );
  await vi.waitFor(() => expect(documentStore.composerDraft?.mode).toBe('note'));
  const textarea = host.querySelector<HTMLTextAreaElement>('.docws-composer textarea');
  if (!textarea) throw new Error('The comment box is missing');
  textarea.value = 'Which one?';
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
  );
  await vi.waitFor(() => expect(documentStore.annotations).toHaveLength(1));
  // "Second" and its space come before the picked words on line 5.
  expect(documentStore.annotations[0].anchor).toMatchObject({
    startLine: 5,
    endLine: 5,
    quote: 'Second paragraph.',
    excerpt: { offset: 7, text: 'paragraph.' },
  });
});

/** Presses the mouse in the editor and selects 'Second' there, its button still held. */
async function selectWhilePressed(view: EditorView) {
  // happy-dom lays nothing out: the selection sits where the test says.
  vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 40, right: 40, top: 60, bottom: 80 });
  vi.spyOn(view, 'moveToLineBoundary').mockImplementation((start) => start);
  vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
  // Focus starts elsewhere: the press moves it into the editor, and that blur ends nothing.
  const elsewhere = host.appendChild(document.createElement('input'));
  elsewhere.focus();
  // A press the editor leaves alone: with no layout, it cannot place one.
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  press.preventDefault();
  view.contentDOM.dispatchEvent(press);
  const from = PASSAGES.indexOf('Second');
  view.dispatch({ selection: { anchor: from, head: from + 6 } });
  view.focus();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

const selectionBarOpen = () =>
  !!document.querySelector('.docws-block-actions')?.classList.contains('is-open');

it('offers Comment on a dragged selection once the button is let go, not while it drags', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  await selectWhilePressed(await edit(''));
  expect(selectionBarOpen()).toBe(false);
  window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
  await vi.waitFor(() => expect(selectionBarOpen()).toBe(true));
});

// Dragging selected text away, a macOS ctrl-click's menu, or leaving the window
// ends a press with no mouseup.
it.each([
  ['the dragged text is dropped', () => new Event('dragend', { bubbles: true })],
  ['a ctrl-click opens the context menu', () => new MouseEvent('contextmenu', { bubbles: true })],
  ['the window loses focus', () => new Event('blur')],
])('offers Comment again once %s', async (_, end) => {
  files['notes.md'] = PASSAGES;
  await mount();
  const view = await edit('');
  await selectWhilePressed(view);
  expect(selectionBarOpen()).toBe(false);
  const event = end();
  (event.bubbles ? view.contentDOM : window).dispatchEvent(event);
  await vi.waitFor(() => expect(selectionBarOpen()).toBe(true));
});

it('opens Compare on the edited passage without including the following line', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const view = await edit('Preface.\n\n');
  const from = view.state.doc.line(5).from;
  view.dispatch({ selection: { anchor: from, head: view.state.doc.line(6).from } });
  host.querySelector<HTMLButtonElement>('.docws-header [aria-label="More"]')?.click();
  button("Compare agents' proposals…")?.click();
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-composer-quote')?.textContent).toBe('First.'),
  );
  expect(files['notes.md']).toContain('Preface.');
  expect(documentStore.selection).toMatchObject({ startLine: 5, endLine: 5, wholeDocument: false });
});

/** Picks the line holding `text` in the editor and opens Compare on it. */
async function compareLine(view: EditorView, text: string) {
  const line = view.state.doc.lineAt(view.state.doc.toString().indexOf(text));
  view.dispatch({ selection: { anchor: line.from, head: line.to } });
  host.querySelector<HTMLButtonElement>('.docws-header [aria-label="More"]')?.click();
  button("Compare agents' proposals…")?.click();
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-composer-quote')?.textContent).toBe(text),
  );
}

const composerAlert = () => host.querySelector('.docws-composer [role="alert"]');

it('keeps a Compare passage that edits move, and lets it go once its text is gone', async () => {
  files['notes.md'] = PASSAGES;
  await mount();
  const view = await edit('');
  await compareLine(view, 'First.');
  expect(documentStore.selection).toMatchObject({ startLine: 3, endLine: 3 });

  view.dispatch({ changes: { from: 0, insert: 'Intro.\n\n' } });
  expect(documentStore.selection?.quote).toBe('First.');
  await flushMarkdownEditor();
  await vi.waitFor(() => expect(documentStore.selection?.startLine).toBe(5));
  expect(documentStore.selection).toMatchObject({ endLine: 5, quote: 'First.' });
  expect(composerAlert()).toBeNull();

  const at = view.state.doc.toString().indexOf('First.');
  view.dispatch({ changes: { from: at, to: at + 'First.'.length, insert: 'Gone.' } });
  await flushMarkdownEditor();
  await vi.waitFor(() => expect(composerAlert()?.textContent).toContain('selection was cleared'));
  expect(documentStore.selection).toBeNull();
});

it('follows a Compare passage through a change made outside the app', async () => {
  let changed: ((payload: unknown) => void) | undefined;
  Object.assign(window, {
    electron: {
      ipcRenderer: {
        on: (channel: string, cb: (payload: unknown) => void) => {
          if (channel === IPC.DocumentChanged) changed = cb;
          return () => undefined;
        },
      },
    },
  });
  const stopListening = initDocumentListeners();
  try {
    files['notes.md'] = PASSAGES;
    await mount();
    const view = await edit('');
    await compareLine(view, 'First.');
    changed?.({
      key: 'doc:docs:notes.md',
      snapshot: {
        content: `${PASSAGES}\nThird.\n`.replace('# Notes', '# Notes\n\nIntro.'),
        headSha: 'def',
        branch: 'main',
        dirty: false,
        missing: false,
      },
    });
    await vi.waitFor(() => expect(documentStore.selection?.startLine).toBe(5));
    expect(documentStore.selection?.quote).toBe('First.');
  } finally {
    stopListening();
    Reflect.deleteProperty(window, 'electron');
  }
});

it('runs on the passage where it stands once pending edits are saved', async () => {
  files['notes.md'] = PASSAGES;
  const scopes: unknown[] = [];
  const answer = vi.mocked(invoke).getMockImplementation();
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    if (channel !== IPC.DispatchDocumentRun) return answer?.(channel, args);
    scopes.push(args?.scope);
    return { id: 'run-1', status: 'running', candidates: [], createdAt: '2026-01-01' };
  });
  await mount();
  const view = await edit('');
  await compareLine(view, 'First.');
  const picked = documentStore.selection;
  if (!picked) throw new Error('No passage was picked');
  view.dispatch({ changes: { from: 0, insert: 'Intro.\n\n' } });

  await dispatchDocumentRun('Tighten it', [{ agent: CLAUDE, count: 1 }], picked);

  expect(scopes).toEqual([expect.objectContaining({ startLine: 5, endLine: 5, quote: 'First.' })]);
});

it('says why no proposal started when pending edits cannot be saved', async () => {
  files['notes.md'] = PASSAGES;
  const answer = vi.mocked(invoke).getMockImplementation();
  const dispatched = vi.fn();
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    if (channel === IPC.WriteDocumentBlock) throw new Error('disk full');
    if (channel === IPC.DispatchDocumentRun) dispatched();
    return answer?.(channel, args);
  });
  await mount();
  const view = await edit('');
  await compareLine(view, 'First.');
  const picked = documentStore.selection;
  if (!picked) throw new Error('No passage was picked');
  view.dispatch({ changes: { from: 0, insert: 'Intro.\n\n' } });

  await expect(
    dispatchDocumentRun('Tighten it', [{ agent: CLAUDE, count: 1 }], picked),
  ).rejects.toThrow('Could not save your edits');
  expect(dispatched).not.toHaveBeenCalled();
  expect(documentStore.dispatching).toBe(false);
});

it('follows a link to a heading in another Markdown editor', async () => {
  files['notes.md'] = '[Jump](other.markdown#setup)\n';
  files['other.markdown'] = '# Other\n\n## Setup\n';
  await mount();
  const view = await edit('');
  vi.spyOn(view, 'posAtCoords').mockReturnValue(3);
  view.contentDOM.dispatchEvent(
    new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }),
  );
  await vi.waitFor(() => {
    const content = host.querySelector<HTMLElement>('.docws-editor-pane .cm-content');
    const next = content && EditorView.findFromDOM(content);
    expect(next?.state.selection.main.head).toBe(files['other.markdown'].indexOf('## Setup'));
  });
});
