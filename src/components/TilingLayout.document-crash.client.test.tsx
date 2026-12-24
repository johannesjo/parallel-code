import assert from 'node:assert/strict';
import { createSignal, ErrorBoundary } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
// Loaded up front: the layout's lazy import would otherwise outlast the first test's wait.
import '../documents/DocumentWorkspacePanel';
import { closeDocumentWorkspace, documentStore, openDocumentWorkspace } from '../documents/store';
import { isOnDocumentFrame } from '../lib/document-frame';
import { fireAndForget, invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { setActiveTask, toggleNewTaskPanel } from '../store/navigation';
import { TilingLayout } from './TilingLayout';

const [crash, setCrash] = createSignal<Error | null>(null);
/** Which open document the crash belongs to; every one unless a test narrows it. */
let crashes = () => true;

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
  fireAndForget: vi.fn(),
  Channel: class {
    dispose() {}
  },
}));
// The document panel itself is real: what it does while it is torn down is part of the crash.
vi.mock('../documents/RightPanel', () => ({
  RightPanel: () => {
    const content = () => {
      const err = crash();
      if (err && crashes()) throw err;
      return 'Side panel';
    };
    return <aside>{content()}</aside>;
  },
}));
vi.mock('./TaskPanel', () => ({ TaskPanel: () => <div>Existing task</div> }));
vi.mock('./NewTaskPanel', () => ({
  NewTaskPanel: () => {
    const content = () => {
      const err = crash();
      if (err) throw err;
      return 'New task form';
    };
    return <form>{content()}</form>;
  },
}));

let dispose: (() => void) | undefined;
let container: HTMLDivElement;

const documentColumn = () => container.querySelector('[data-task-id^="doc-agent-"]');

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label,
  );
  assert(found, `Missing button: ${label}`);
  return found;
}

const documentProject = (id: string, documentPath = 'notes.txt') => ({
  id,
  name: id,
  path: `/${id}`,
  color: '#abc',
  kind: 'document' as const,
  documentPath,
});

beforeEach(async () => {
  setCrash(null);
  crashes = () => true;
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.ReadDocument ? { content: 'Text.\n', missing: false, dirty: false } : [],
  );
  setStore({
    projects: [documentProject('docs'), documentProject('other')],
    documentWorkspacesEnabled: true,
    tasks: {
      task: {
        id: 'task',
        name: 'Task',
        projectId: 'project',
        branchName: '',
        worktreePath: '/repo',
        gitIsolation: 'worktree',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
      },
    },
    taskOrder: ['task'],
    focusMode: false,
  });
  setActiveTask('task');
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => (
      <ErrorBoundary fallback={<p>Whole window replaced</p>}>
        <TilingLayout />
      </ErrorBoundary>
    ),
    container,
  );
  await openDocumentWorkspace('docs', { fullPage: false });
  await vi.waitFor(() => expect(documentColumn()?.textContent).toContain('Side panel'));
});

afterEach(() => {
  dispose?.();
  closeDocumentWorkspace();
  setStore({ projects: [], tasks: {}, agents: {}, taskOrder: [], activeTaskId: null });
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it('keeps a document workspace crash in its own column', () => {
  setCrash(new RangeError('Invalid code point'));

  expect(container.textContent).not.toContain('Whole window replaced');
  expect(container.querySelector('[data-task-id="task"]')?.textContent).toBe('Existing task');
  expect(documentColumn()?.textContent).toContain('Panel crashed');
  expect(documentColumn()?.textContent).toContain('Invalid code point');
  // Still open and selected, so the error also shows in the full-page view.
  expect(store.activeDocumentProjectId).toBe('docs');
  expect(store.activeTaskId).toBe('doc-agent-docs');
});

it('shows the document again on Retry once the cause is gone, and the error until then', async () => {
  setCrash(new Error('Broken'));
  button('Retry').click();
  await vi.waitFor(() => expect(documentColumn()?.textContent).toContain('Broken'));

  setCrash(null);
  button('Retry').click();
  await vi.waitFor(() => expect(documentColumn()?.textContent).toContain('Side panel'));
  expect(documentColumn()?.textContent).not.toContain('Panel crashed');
});

it('closes the crashed document and goes back to the task it was opened from', () => {
  setCrash(new Error('Broken'));
  button('Close document').click();

  expect(documentColumn()).toBeNull();
  expect(documentStore.projectId).toBeNull();
  expect(store.activeTaskId).toBe('task');
  expect(container.querySelector('[data-task-id="task"]')?.textContent).toBe('Existing task');
});

it('closes the crashed document when its project is removed', () => {
  setCrash(new Error('Broken'));
  setStore('projects', [documentProject('other')]);

  expect(documentColumn()).toBeNull();
  expect(documentStore.projectId).toBeNull();
});

it.each(['notes.txt', 'plan.txt'])('opens %s of another project over a crash', async (file) => {
  setStore('projects', [documentProject('docs'), documentProject('other', file)]);
  crashes = () => store.activeDocumentProjectId === 'docs';
  setCrash(new Error('Broken'));
  expect(documentColumn()?.textContent).toContain('Panel crashed');
  await openDocumentWorkspace('other', { fullPage: false });

  await vi.waitFor(() => expect(documentColumn()?.textContent).toContain('Side panel'));
  expect(documentColumn()?.getAttribute('data-task-id')).toBe('doc-agent-other');
});

it('opens another file of the project in place of one that keeps crashing', async () => {
  crashes = () => documentStore.documentPath === 'notes.txt';
  setCrash(new Error('Broken'));
  expect(documentColumn()?.textContent).toContain('Panel crashed');
  await openDocumentWorkspace('docs', { documentPath: 'other.txt', fullPage: false });

  await vi.waitFor(() => expect(documentColumn()?.textContent).toContain('Side panel'));
});

it('counts a click on the error as inside the document, so it does not leave full page', () => {
  setCrash(new Error('Broken'));
  const message = [...container.querySelectorAll('div')].find((d) => d.textContent === 'Broken');
  assert(message?.parentElement);

  expect(isOnDocumentFrame(container, message)).toBe(false);
  expect(isOnDocumentFrame(container, message.parentElement)).toBe(false);
});

it('keeps a crash of the new task form in its own column too', () => {
  closeDocumentWorkspace();
  toggleNewTaskPanel(true);
  expect(container.textContent).toContain('New task form');
  setCrash(new Error('Broken'));
  expect(container.textContent).not.toContain('Whole window replaced');
  expect(container.textContent).toContain('New task form crashed');
  expect(container.querySelector('[data-task-id="task"]')?.textContent).toBe('Existing task');

  button('Close').click();
  expect(store.showNewTaskPanel).toBe(false);
  expect(container.textContent).not.toContain('crashed');
});

it('offers a restart instead of a retry when the app was updated underneath', () => {
  setCrash(new TypeError('Failed to fetch dynamically imported module: app://x.js'));
  expect(documentColumn()?.textContent).toContain('Parallel Code was updated');
  button('Restart').click();
  expect(fireAndForget).toHaveBeenCalledWith(IPC.RestartApp);
});
