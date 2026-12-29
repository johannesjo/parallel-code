import { render } from 'solid-js/web';
import type { ChatStateMessage } from '../../electron/shared/chat-patch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentChatView } from './AgentChatView';
import type { ChatProps } from './chat/ChatView';
import { composerMemoryFor } from './chat/composer-memory';
import { store, setStore } from '../store/core';
import { printedPrLink } from '../store/printed-pr-links';
import { IPC } from '../../electron/ipc/channels';
import type { AgentChatState, ChatItem } from '../../electron/shared/agent-chat-types';
import type { Task } from '../store/types';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(channel: unknown, args?: unknown) => Promise<unknown>>(async () => undefined),
  sendPrompt: vi.fn(async () => undefined),
  settleChildUpdate: vi.fn(),
  saveState: vi.fn(),
  chatProps: undefined as ChatProps | undefined,
  openFileInEditor: vi.fn(async () => {}),
  revealItemInDir: vi.fn(async () => {}),
  openCanvasDocument: vi.fn(),
  editAsDocument: vi.fn(),
  rememberFromPrompt: vi.fn(async () => undefined),
  setTaskFocusedPanel: vi.fn(),
  registerFocusFn: vi.fn<(key: string, fn: () => void) => void>(),
  channel: undefined as
    | { onmessage: ((state: ChatStateMessage) => void) | null; dispose: () => void }
    | undefined,
}));
vi.mock('../lib/ipc', () => ({
  invoke: mocks.invoke,
  Channel: class {
    id = 'channel-id';
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      mocks.channel = this;
    }
  },
}));
vi.mock('../store/persistence', () => ({ saveState: mocks.saveState }));
vi.mock('../store/memory', () => ({ rememberFromPrompt: mocks.rememberFromPrompt }));
vi.mock('../lib/shell', () => ({
  openFileInEditor: mocks.openFileInEditor,
  revealItemInDir: mocks.revealItemInDir,
}));
vi.mock('../store/canvas', () => ({ openCanvasDocument: mocks.openCanvasDocument }));
vi.mock('../documents/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../documents/store')>()),
  editAsDocument: mocks.editAsDocument,
}));
vi.mock('../store/tasks', () => ({
  sendPrompt: mocks.sendPrompt,
  clearPrefillPrompt: (taskId: string) => setStore('tasks', taskId, 'prefillPrompt', undefined),
  clearInitialPrompt: (taskId: string) => setStore('tasks', taskId, 'initialPrompt', undefined),
}));
vi.mock('../store/task-input', () => ({
  setTaskPromptDraft: (taskId: string, value: string) =>
    setStore('tasks', taskId, 'promptDraft', value),
  setTaskPromptDraftActive: (taskId: string, active: boolean) =>
    setStore('tasks', taskId, 'promptDraftActive', active),
}));
vi.mock('../store/child-updates', () => ({ settleChildUpdate: mocks.settleChildUpdate }));
vi.mock('../store/focus', () => ({ registerAction: vi.fn(), unregisterAction: vi.fn() }));
vi.mock('../store/focused-panel', () => ({
  registerFocusFn: mocks.registerFocusFn,
  unregisterFocusFn: vi.fn(),
  setTaskFocusedPanel: mocks.setTaskFocusedPanel,
}));
// Stands in for the chat itself: it keeps the live props and shows the transcript
// and a Decline button, which is all these tests look at.
vi.mock('./chat/ChatView', async () => {
  const { createEffect } = await import('solid-js');
  return {
    ChatView: (props: ChatProps) => {
      // eslint-disable-next-line solid/reactivity -- tests read the live props later
      mocks.chatProps = props;
      const element = document.createElement('div');
      element.className = 'mock-chat';
      const text = document.createElement('p');
      const button = document.createElement('button');
      button.textContent = 'Decline';
      button.onclick = () => {
        const request = props.state.requests[0];
        if (request) void props.onRespond(request, { decision: 'decline', note: 'Use pnpm' });
      };
      createEffect(() => {
        text.textContent =
          props.state.items.map((i) => i.text).join(' ') +
          props.state.requests.map((r) => r.text).join(' ');
      });
      element.append(text, button);
      return element;
    },
  };
});

let dispose: (() => void) | undefined;
let container: HTMLDivElement;
const task = () => store.tasks['task-1'];
/** The image viewer's marked-up canvas of a file, present while it loads too. */
const imageCanvas = (name: string) =>
  document.querySelector(`canvas[aria-label="${name}, marked up"]`);
/** happy-dom loads no images; this one loads at once and records what it was given. */
function loadImagesAtOnce(): { lastSrc: () => string } {
  let lastSrc = '';
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 200;
      naturalHeight = 100;
      onload: (() => void) | null = null;
      set src(url: string) {
        lastSrc = url;
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  return { lastSrc: () => lastSrc };
}
const state = (overrides: Partial<AgentChatState> = {}): AgentChatState => ({
  status: 'ready',
  threadId: 'thread-1',
  items: [],
  requests: [],
  ...overrides,
});
/** Waits for the first render and returns its live props, so a caller that
 *  cleared `chatProps` can still read the result without re-narrowing it. */
async function tick(): Promise<ChatProps> {
  await vi.waitFor(() => expect(mocks.chatProps).toBeDefined());
  return mocks.chatProps as ChatProps;
}

beforeEach(() => {
  vi.clearAllMocks();
  setStore('editorCommand', '');
  mocks.sendPrompt.mockReset();
  mocks.sendPrompt.mockResolvedValue(undefined);
  mocks.chatProps = undefined;
  mocks.invoke.mockResolvedValue(undefined);
  setStore('tasks', {
    'task-1': {
      id: 'task-1',
      agentIds: ['agent-1'],
      worktreePath: '/worktree',
      mainAgentView: 'chat',
      codexChatThreadId: 'saved-thread',
      promptDraft: 'Fix tests',
    } as Task,
  });
  setStore('agents', {
    'agent-1': {
      id: 'agent-1',
      taskId: 'task-1',
      def: {
        id: 'codex',
        name: 'Codex',
        command: 'codex',
        args: [],
        resume_args: [],
        skip_permissions_args: [],
        description: '',
      },
      status: 'running',
      resumed: false,
      generation: 0,
      exitCode: null,
      signal: null,
      lastOutput: [],
      chatState: state(),
    },
  });
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(() => {
  dispose?.();
  container.remove();
  vi.unstubAllGlobals();
});

describe('Codex chat view', () => {
  it('passes a PR reported by Codex to the task’s PR checker once', () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const url = 'https://github.com/acme/app/pull/42';
    const next = { ...state(), printedPrUrl: url };
    mocks.channel?.onmessage?.(next);
    const link = printedPrLink();
    expect(link).toEqual({ taskId: 'task-1', url });
    mocks.channel?.onmessage?.(next);
    expect(printedPrLink()).toBe(link);
  });

  it('does not go through the rest of the conversation for each piece of a reply', async () => {
    let visits = 0;
    // `reconcile` lists the keys of every object it goes through.
    const activity = new Proxy<NonNullable<ChatItem['activity']>>(
      { type: 'command', status: 'completed', label: 'Bash', command: 'npm test' },
      {
        ownKeys: (target) => {
          visits++;
          return Reflect.ownKeys(target);
        },
      },
    );
    const answer = (text: string): ChatItem => ({ id: 'answer', kind: 'assistant', text });
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    mocks.channel?.onmessage?.(
      state({ items: [{ id: 'call', kind: 'tool', text: '', activity }, answer('One')] }),
    );
    const chat = await tick();
    visits = 0;
    const { items: _, ...rest } = state({ status: 'working' });
    mocks.channel?.onmessage?.({
      patch: true,
      state: rest,
      items: [answer('One two')],
      itemIds: ['call', 'answer'],
    });
    expect(visits).toBe(0);
    expect(chat.state.items.map((item) => item.text)).toEqual(['', 'One two']);
    expect(chat.state.items[0].activity?.command).toBe('npm test');
  });

  it('invites Project chat to plan the project and other tasks to change code', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    expect((await tick()).empty).toBeUndefined();
    dispose();
    mocks.chatProps = undefined;

    const projectChat = { ...task(), id: 'kanban-agent-proj', name: 'Acme' };
    dispose = render(
      () => <AgentChatView task={projectChat} agentId="agent-1" active />,
      container,
    );
    const invitation = (await tick()).empty;
    expect(invitation?.title).toBe('What’s next for Acme?');
    expect(invitation?.action).toMatchObject({ label: 'Set up this project', disabled: false });
  });

  it('gives Project chat’s messages to its project to keep, and leaves a task’s in its chat', async () => {
    setStore('projects', [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }]);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    expect((await tick()).savedQueue).toBeUndefined();
    dispose();
    mocks.chatProps = undefined;

    const projectChat = { ...task(), id: 'kanban-agent-proj', projectId: 'proj' };
    dispose = render(
      () => <AgentChatView task={projectChat} agentId="agent-1" active />,
      container,
    );
    const chat = await tick();
    chat.savedQueue?.add('Dark mode', []);
    expect(store.projects[0]?.projectChatOutbox).toMatchObject([
      { kind: 'typed', text: 'Dark mode' },
    ]);
    expect(chat.savedQueue?.messages.map((message) => message.text)).toEqual(['Dark mode']);
    setStore('projects', []);
  });

  it('pauses what waits for Project chat in another conversation, and commands on each connect', async () => {
    const id = 'kanban-agent-proj';
    const createdAt = '2026-12-22T10:00:00.000Z';
    setStore('projects', [
      {
        id: 'proj',
        name: 'Acme',
        path: '/repo',
        color: '#fff',
        // As the app loads it after a restart. From a phone, `!` runs nothing.
        projectChatOutbox: [
          { id: 'c1', kind: 'typed', text: '!npm test', createdAt },
          { id: 'c2', kind: 'phone', text: '!important', createdAt },
        ],
      },
    ]);
    setStore('tasks', id, {
      ...task(),
      id,
      projectId: 'proj',
      chatSessions: [{ provider: 'codex', threadId: 'older', title: 'Older', updatedAt: 1 }],
    });
    dispose = render(
      () => <AgentChatView task={store.tasks[id]} agentId="agent-1" active />,
      container,
    );
    const connected = () => vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    await connected();
    const queue = (await tick()).savedQueue;
    const paused = () =>
      queue?.messages.filter((message) => message.held).map((message) => message.text);
    mocks.channel?.onmessage?.(state({ status: 'working' }));
    expect(paused()).toEqual(['!npm test']);

    queue?.add('Dark mode', []);
    queue?.add('!git push', []);
    mocks.channel?.onmessage?.(state({ status: 'closed' }));
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Reconnect')
      ?.click();
    expect(paused()).toEqual(['!npm test', '!git push']);
    await connected();

    const all = ['!npm test', '!important', 'Dark mode', '!git push'];
    mocks.chatProps?.onNewChat?.();
    expect(paused()).toEqual(all);
    await connected();

    queue?.sendOn();
    expect(paused()).toEqual([]);
    mocks.chatProps?.history?.[0].open();
    expect(paused()).toEqual(all);
    await connected();
    setStore('projects', []);
  });

  it('routes a Codex shell command to the desktop shell action', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    await chat.onShell?.('pwd');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'shell',
      agentId: 'agent-1',
      command: 'pwd',
    });
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
  });

  it('settles a child update left over from the terminal only when it is sent unchanged', async () => {
    const update = { batchId: 'batch', notificationIds: ['child'], text: 'Child finished\n' };
    setStore('tasks', 'task-1', 'pastedChildUpdate', update);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() => expect(mocks.chatProps).toBeDefined());

    await mocks.chatProps?.onSend('Child finished, look at it', []);
    expect(mocks.settleChildUpdate).not.toHaveBeenCalled();

    mocks.sendPrompt.mockRejectedValueOnce(new Error('Chat closed'));
    await expect(mocks.chatProps?.onSend('Child finished', [])).rejects.toThrow('Chat closed');
    expect(mocks.settleChildUpdate).not.toHaveBeenCalled();

    await mocks.chatProps?.onSend('Child finished', []);
    expect(mocks.settleChildUpdate.mock.calls).toEqual([['task-1', update]]);
  });

  it('sends a queued first prompt once the chat has started', async () => {
    let finishStart = () => {};
    mocks.invoke.mockImplementation((channel, args) =>
      channel === IPC.AgentChat && (args as { action?: string })?.action === 'start'
        ? new Promise((resolve) => (finishStart = () => resolve(undefined)))
        : Promise.resolve(undefined),
    );
    setStore('tasks', 'task-1', 'initialPrompt', 'Fix the tests');
    setStore('tasks', 'task-1', 'promptDraft', 'Fix the tests');
    let accept = () => {};
    mocks.sendPrompt.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (accept = resolve));
      setStore('tasks', 'task-1', 'initialPrompt', undefined);
    });

    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        IPC.AgentChat,
        expect.objectContaining({ action: 'start' }),
      ),
    );
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    finishStart();
    await vi.waitFor(() =>
      expect(mocks.sendPrompt).toHaveBeenCalledExactlyOnceWith(
        'task-1',
        'agent-1',
        'Fix the tests',
      ),
    );
    mocks.channel?.onmessage?.(state({ status: 'working' }));
    expect(mocks.chatProps?.disabled).toBe(false);
    expect(task().promptDraft).toBe('');
    dispose();
    mocks.invoke.mockResolvedValue(undefined);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    mocks.chatProps?.onDraft('My follow-up');
    accept();
    await vi.waitFor(() => expect(task().initialPrompt).toBeUndefined());
    mocks.channel?.onmessage?.(state());
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect(task().promptDraft).toBe('My follow-up');
  });

  it('keeps a failed first prompt available for a manual retry', async () => {
    setStore('tasks', 'task-1', 'initialPrompt', 'Original request');
    setStore('tasks', 'task-1', 'promptDraft', '');
    mocks.sendPrompt.mockRejectedValueOnce(new Error('Send failed'));

    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() =>
      expect(container.querySelector('.codex-chat-error')?.textContent ?? '').toContain(
        'Send failed',
      ),
    );
    expect(task().initialPrompt).toBe('Original request');
    expect(task().promptDraft).toBe('Original request');
    mocks.channel?.onmessage?.(state());
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
  });

  it('shows the queued first prompt when the chat cannot start, and sends it on reconnect', async () => {
    setStore('tasks', 'task-1', { initialPrompt: 'Original request', promptDraft: undefined });
    mocks.invoke.mockRejectedValueOnce(new Error('Not signed in'));

    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() =>
      expect(container.querySelector('.codex-chat-error')?.textContent ?? '').toContain(
        'Not signed in',
      ),
    );
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(task().promptDraft).toBe('Original request');

    container.querySelector<HTMLButtonElement>('.codex-chat-reconnect button')?.click();
    await vi.waitFor(() =>
      expect(mocks.sendPrompt).toHaveBeenCalledExactlyOnceWith(
        'task-1',
        'agent-1',
        'Original request',
      ),
    );
    expect(task().promptDraft).toBe('');
  });

  it('leaves a user edited draft alone while the chat starts', async () => {
    setStore('tasks', 'task-1', 'initialPrompt', 'Original request');
    setStore('tasks', 'task-1', 'promptDraft', 'User edited draft');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(task().initialPrompt).toBe('Original request');
    expect(task().promptDraft).toBe('User edited draft');
    await mocks.chatProps?.onSend('User edited draft', []);
    expect(task().initialPrompt).toBeUndefined();
  });

  it('offers the published tour only while one is held', async () => {
    const onOpenTour = vi.fn();
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active onOpenTour={onOpenTour} />,
      container,
    );
    const props = await tick();
    expect(props.onOpenTour).toBeUndefined();
    setStore('tasks', 'task-1', 'agentTour', {
      revision: 1,
      payload: { subject: 'Auth', gist: {}, cards: [] },
    });
    props.onOpenTour?.();
    expect(onOpenTour).toHaveBeenCalledOnce();
  });

  it('opens source citations at the cited line in the configured editor', async () => {
    setStore('editorCommand', 'code');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('/worktree/src/app.ts:12:3');
    chat.onOpenFile?.('src/app.ts:12');
    chat.onOpenFile?.('src/app.ts');
    chat.onOpenFile?.('README.md:12');
    chat.onOpenFile?.('./README.md:12');
    chat.onOpenFile?.('/worktree/docs/design.md:10:2');
    chat.onOpenFile?.('/home/me/Downloads/report.csv:4');
    expect(mocks.revealItemInDir.mock.calls).toEqual([['/home/me/Downloads/report.csv']]);
    expect(mocks.openFileInEditor.mock.calls).toEqual([
      ['/worktree', 'src/app.ts', { line: 12, editorCommand: 'code' }],
      ['/worktree', 'src/app.ts', { line: 12, editorCommand: 'code' }],
      ['/worktree', 'src/app.ts', { line: undefined, editorCommand: 'code' }],
    ]);
    expect(mocks.openCanvasDocument.mock.calls).toEqual([
      ['task-1', 'README.md'],
      ['task-1', 'README.md'],
      ['task-1', 'docs/design.md'],
    ]);
  });

  it('opens Markdown and HTML links in the document viewer when document workspaces are on', async () => {
    setStore('documentWorkspacesEnabled', true);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('README.md:12');
    chat.onOpenFile?.('docs/page.html');
    chat.onOpenFile?.('/home/me/notes.md');
    setStore('documentWorkspacesEnabled', false);
    expect(mocks.editAsDocument.mock.calls).toEqual([
      ['/worktree/README.md', 'task-1'],
      ['/worktree/docs/page.html', 'task-1'],
      ['/home/me/notes.md', 'task-1'],
    ]);
    expect(mocks.openCanvasDocument).not.toHaveBeenCalled();
    expect(mocks.openFileInEditor).not.toHaveBeenCalled();
  });

  it('shows cited images in the in-app viewer, inside the worktree or not', async () => {
    setStore('editorCommand', 'code');
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.ReadImageFile ? 'data:image/png;base64,AQID' : undefined,
    );
    const images = loadImagesAtOnce();
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    await chat.onOpenFile?.('/home/me/Downloads/mock.PNG');
    await chat.onOpenFile?.('docs/shot.png:3');
    await chat.onOpenFile?.('~/Pictures/plan.svg');
    const reads = mocks.invoke.mock.calls.filter(([channel]) => channel === IPC.ReadImageFile);
    expect(reads.map(([, args]) => args)).toEqual([
      { filePath: '/home/me/Downloads/mock.PNG' },
      { filePath: '/worktree/docs/shot.png' },
      { filePath: '~/Pictures/plan.svg' },
    ]);
    expect(mocks.revealItemInDir).not.toHaveBeenCalled();
    expect(mocks.openFileInEditor).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(imageCanvas('plan.svg')).not.toBeNull());
    expect(images.lastSrc()).toBe('data:image/png;base64,AQID');
  });

  it('reads linked images from the worktree, and never from a network path', async () => {
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.ReadImageFile
        ? 'data:image/png;base64,AQID'
        : channel === IPC.ImageFileExists || undefined,
    );
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const { linkedImages } = await tick();
    expect(await linkedImages?.locate('docs/shot.png')).toBe('/worktree/docs/shot.png');
    expect(await linkedImages?.locate('./docs/shot.png')).toBe('/worktree/docs/shot.png');
    expect(await linkedImages?.read('/worktree/docs/shot.png')).toBe('data:image/png;base64,AQID');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.ImageFileExists, {
      filePath: '/worktree/docs/shot.png',
    });
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.ReadImageFile, {
      filePath: '/worktree/docs/shot.png',
    });

    mocks.invoke.mockClear();
    expect(await linkedImages?.locate('\\\\host\\share\\shot.png')).toBeUndefined();
    expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.ImageFileExists, expect.anything());
  });

  it('returns a cited image to this chat’s existing draft', async () => {
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.ReadImageFile ? 'data:image/png;base64,AQID' : undefined,
    );
    loadImagesAtOnce();
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('docs/shot.png');
    const add = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
        (button) => button.textContent === 'Add to chat',
      );
    // Add stays disabled until the image has loaded.
    await vi.waitFor(() => expect(add()?.disabled).toBe(false));
    add()?.click();

    await vi.waitFor(() => expect(add()).toBeUndefined());
    expect(composerMemoryFor(chat.memoryScope, chat.agentName, 'thread-1').images()).toEqual([
      { name: 'shot.png', mediaType: 'image/png', data: 'AQID' },
    ]);
    expect(chat.draft).toBe('Fix tests');
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
  });

  it('joins a relative image citation onto a Windows worktree for the viewer', async () => {
    setStore('tasks', 'task-1', 'worktreePath', 'C:\\Repo\\');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    await chat.onOpenFile?.('docs/shot.png');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.ReadImageFile, {
      filePath: 'C:\\Repo/docs/shot.png',
    });
  });

  it('keeps Windows image citations in transcript order across folders', async () => {
    setStore('tasks', 'task-1', 'worktreePath', 'C:\\Repo\\Worktree');
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.ReadImageFile ? 'data:image/png;base64,AQID' : undefined,
    );
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    const before = 'C:\\Repo\\Worktree\\screens\\before.png';
    const after = 'C:\\Downloads\\after.png';
    // Not in the page: a long chat has only the entries the reader has looked for there.
    const items: ChatItem[] = [
      { id: 'a', kind: 'assistant', text: `The old look: [before](${before}).` },
      { id: 'b', kind: 'thinking', text: 'See screens/notes.md, and see .png files.' },
      { id: 'c', kind: 'assistant', text: `The new look is [after](${after}).` },
    ];
    mocks.channel?.onmessage?.(state({ items }));
    await chat.onOpenFile?.(before);
    document.querySelector<HTMLButtonElement>('[title="Next image (→)"]')?.click();
    await vi.waitFor(() => expect(imageCanvas('after.png')).not.toBeNull());
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.ReadImageFile, { filePath: after });
    expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.ListSiblingImages, expect.anything());
  });

  it('opens a changed source file at its cited line in the diff without a configured editor', async () => {
    const review = vi.fn();
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.GetChangedFiles ? [{ path: 'src/app.ts', status: 'M' }] : undefined,
    );
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active onReview={review} />,
      container,
    );
    const chat = await tick();
    await chat.onOpenFile?.('/worktree/src/app.ts:8:2');
    expect(review).toHaveBeenCalledWith('src/app.ts', 8);
    expect(mocks.openFileInEditor).not.toHaveBeenCalled();
    await chat.onOpenFile?.('src/other.ts:5');
    expect(mocks.openFileInEditor).toHaveBeenCalledWith('/worktree', 'src/other.ts', {
      line: 5,
      editorCommand: '',
    });
  });

  it('opens a case-mismatched Windows citation with Git’s spelling and prefers an exact match', async () => {
    setStore('tasks', 'task-1', 'worktreePath', 'C:\\Repo');
    const review = vi.fn();
    mocks.invoke.mockImplementation(async (channel) =>
      channel === IPC.GetChangedFiles
        ? [
            { path: 'src/App.ts', status: 'M' },
            { path: 'src/other.ts', status: 'M' },
            { path: 'src/Other.ts', status: 'M' },
          ]
        : undefined,
    );
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active onReview={review} />,
      container,
    );
    const chat = await tick();
    await chat.onOpenFile?.('c:/repo/SRC/app.ts:12');
    await chat.onOpenFile?.('src/Other.ts:21');
    expect(review.mock.calls).toEqual([
      ['src/App.ts', 12],
      ['src/Other.ts', 21],
    ]);
  });

  it('routes Windows drive paths against the worktree using either separator', async () => {
    setStore('editorCommand', 'code');
    setStore('tasks', 'task-1', 'worktreePath', 'C:\\Repo');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('c:/Repo/src/App.ts:12');
    chat.onOpenFile?.('C:\\Repo\\src\\App.ts:12:3');
    chat.onOpenFile?.('C:\\Repo2\\outside.md:9');
    expect(mocks.openFileInEditor.mock.calls).toEqual([
      ['C:\\Repo', 'src/App.ts', { line: 12, editorCommand: 'code' }],
      ['C:\\Repo', 'src/App.ts', { line: 12, editorCommand: 'code' }],
    ]);
    expect(mocks.revealItemInDir).toHaveBeenCalledWith('C:/Repo2/outside.md');
    expect(mocks.openCanvasDocument).not.toHaveBeenCalled();
  });

  it('focuses a linked document after the enclosing pane handles the click', async () => {
    setStore('activeTaskId', null);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('/worktree/project-plan.md');
    expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
    // The pointer selects this task as the original link click bubbles up.
    setStore('activeTaskId', 'task-1');
    await Promise.resolve();
    expect(mocks.openCanvasDocument).toHaveBeenCalledWith('task-1', 'project-plan.md');
    expect(mocks.setTaskFocusedPanel).toHaveBeenCalledWith('task-1', 'canvas');
  });

  it('does not move focus after leaving the linked document task', async () => {
    setStore('activeTaskId', 'task-1');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    chat.onOpenFile?.('project-plan.md');
    setStore('activeTaskId', 'other-task');
    await Promise.resolve();
    expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
  });

  it('references dropped files inside the worktree relatively and others absolutely', async () => {
    const paths = new Map<File, string>();
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { getPathForFile: (file: File) => paths.get(file) ?? '' },
    });
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    const inside = new File(['x'], 'app.ts');
    const outside = new File(['x'], 'report.pdf');
    paths.set(inside, '/worktree/src/app.ts');
    paths.set(outside, '/home/me/Downloads/report.pdf');
    expect(chat.dropPathFor?.(inside)).toBe('src/app.ts');
    expect(chat.dropPathFor?.(outside)).toBe('/home/me/Downloads/report.pdf');
    expect(chat.dropPathFor?.(new File(['x'], 'from-browser.png'))).toBeUndefined();
  });

  it('ignores New chat while a connection is starting or being replaced', async () => {
    let release = () => {};
    const pending = () =>
      new Promise((resolve) => {
        release = () => resolve(undefined);
      });
    mocks.invoke.mockImplementationOnce(pending);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    expect(chat.disabled).toBe(true);
    chat.onNewChat?.();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    mocks.invoke.mockImplementationOnce(pending);
    chat.onNewChat?.();
    expect(mocks.chatProps?.disabled).toBe(true);
    chat.onNewChat?.();
    expect(
      mocks.invoke.mock.calls.filter((call) => (call[1] as { action: string }).action === 'stop'),
    ).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
  });

  it('applies a streamed patch to the conversation it already shows', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    const question = { id: 'u', kind: 'user' as const, text: 'Why?' };
    mocks.channel?.onmessage?.(state({ status: 'working', items: [question] }));
    mocks.channel?.onmessage?.({
      patch: true,
      state: { status: 'working', threadId: 'thread-1', requests: [] },
      items: [{ id: 'a', kind: 'assistant', text: 'Because' }],
      itemIds: ['u', 'a'],
    });
    expect(mocks.chatProps?.state.items).toEqual([
      question,
      { id: 'a', kind: 'assistant', text: 'Because' },
    ]);
  });

  it('updates matching items by ID and skips an incomplete patch without partial edits', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    const answer = (id: string, text: string): ChatItem => ({ id, kind: 'assistant', text });
    mocks.channel?.onmessage?.(state({ items: [answer('a', 'One'), answer('b', 'Two')] }));
    const first = chat.state.items[0];
    const update = {
      patch: true as const,
      state: { status: 'working' as const, threadId: 'thread-1', requests: [] },
      items: [answer('b', 'Second'), answer('a', 'First')],
    };
    mocks.channel?.onmessage?.({ ...update, itemIds: ['a', 'missing'] });
    expect(chat.state.status).toBe('ready');
    expect(container.querySelector('.mock-chat p')?.textContent).toBe('One Two');
    mocks.channel?.onmessage?.({ ...update, itemIds: ['a', 'b'] });
    expect(chat.state.status).toBe('working');
    expect(chat.state.items[0]).toBe(first);
    expect(container.querySelector('.mock-chat p')?.textContent).toBe('First Second');
  });

  it('displays the effective permission mode even when the saved preference differs', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('tasks', 'task-1', 'chatPermissionMode', 'plan');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(state({ permissionMode: 'acceptEdits' }));
    expect(mocks.chatProps?.permissionMode).toBe('acceptEdits');
  });

  it('reattaches to the saved thread and preserves streamed state and new conversation ids', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    expect(mocks.invoke).toHaveBeenCalledWith(
      IPC.AgentChat,
      expect.objectContaining({
        action: 'start',
        threadId: 'saved-thread',
        cwd: '/worktree',
        channelId: 'channel-id',
      }),
    );
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Done' }] }));
    await tick();
    expect(container.querySelector('.mock-chat')?.textContent).toContain('Done');
    expect(task().codexChatThreadId).toBe('thread-1');
    expect(mocks.saveState).toHaveBeenCalled();
    dispose();
    dispose = undefined;
    expect(mocks.channel?.dispose).toHaveBeenCalled();
    // Hiding the view must not kill a live conversation.
    expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.KillAgent, expect.anything());
  });

  it('hands the task’s extra folders to a Codex chat and a Claude chat', async () => {
    setStore('tasks', 'task-1', 'extraFolders', ['/code/api']);
    const lastStart = () =>
      mocks.invoke.mock.calls.findLast(
        ([channel, args]) =>
          channel === IPC.AgentChat && (args as { action?: string }).action === 'start',
      )?.[1] as { extraFolders?: string[] } | undefined;
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() => expect(lastStart()?.extraFolders).toEqual(['/code/api']));

    dispose();
    mocks.invoke.mockClear();
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() => expect(lastStart()?.extraFolders).toEqual(['/code/api']));
  });

  it('starts a Codex chat with the task’s choice of automatic review', async () => {
    setStore('tasks', 'task-1', 'codexAutoReview', true);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        IPC.AgentChat,
        expect.objectContaining({ action: 'start', provider: 'codex', autoReview: true }),
      ),
    );
  });

  it('resumes a Claude chat on the same session with flags picked from its context menu', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    setStore('tasks', 'task-1', 'claudeChatSessionId', 'claude-saved');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    container
      .querySelector('.mock-chat')
      ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent === 'Resume with flags…',
    );
    item?.click();
    const field = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Extra flags"]');
      expect(input).not.toBeNull();
      return input as HTMLInputElement;
    });
    field.value = '--chrome';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenLastCalledWith(
        IPC.AgentChat,
        expect.objectContaining({
          action: 'start',
          // The session the chat is running, which the fixture's live state names.
          threadId: 'thread-1',
          extraArgs: ['--chrome'],
        }),
      ),
    );
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'stop',
      agentId: 'agent-1',
    });
    expect(store.agents['agent-1'].def.extra_args).toEqual(['--chrome']);
  });

  it('offers a file link’s open, reveal and copy actions on right-click, as the terminal does', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    const link = document.createElement('a');
    link.href = `#parallel-code-file=${encodeURIComponent('/home/me/tmp/work-recap.html')}`;
    container.querySelector('.mock-chat')?.append(link);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const labels = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    );
    expect(labels).toEqual(['View page', 'Open in browser', 'Show in folder', 'Copy path']);
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'Show in folder')
      ?.click();
    expect(mocks.revealItemInDir).toHaveBeenCalledWith('/home/me/tmp/work-recap.html');
  });

  it('offers a changed file’s diff and the side panel, as the terminal does', async () => {
    const open = vi.fn();
    const onOpenInSidePanel = vi.fn();
    dispose = render(
      () => (
        <AgentChatView
          task={task()}
          agentId="agent-1"
          active
          changes={{ has: (path) => path === 'docs/plan.md', open }}
          onOpenInSidePanel={onOpenInSidePanel}
        />
      ),
      container,
    );
    await tick();
    const link = document.createElement('a');
    link.href = `#parallel-code-file=${encodeURIComponent(`${task().worktreePath}/docs/plan.md`)}`;
    container.querySelector('.mock-chat')?.append(link);
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const item = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent === label,
      );
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('Open in changes');
    item('Open in side panel')?.click();
    expect(onOpenInSidePanel).toHaveBeenCalledWith('docs/plan.md');
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    item('Open in changes')?.click();
    expect(open).toHaveBeenCalledWith('docs/plan.md');
  });

  it('leaves text fields and Codex chats without a selection to their own right-click', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    container.querySelector('.mock-chat')?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('uses Claude labels and its own session id without replacing the Codex conversation', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    setStore('tasks', 'task-1', 'claudeChatSessionId', 'claude-saved');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(mocks.invoke).toHaveBeenCalledWith(
      IPC.AgentChat,
      expect.objectContaining({ provider: 'claude', threadId: 'claude-saved' }),
    );
    expect(mocks.chatProps?.agentName).toBe('Claude');
    expect(container.querySelector('[aria-label="Claude conversation"]')).not.toBeNull();
    mocks.channel?.onmessage?.(state({ threadId: 'claude-new', items: [] }));
    expect(task().claudeChatSessionId).toBe('claude-saved');
    mocks.channel?.onmessage?.(
      state({ threadId: 'claude-new', items: [{ id: 'u', kind: 'user', text: 'Accepted' }] }),
    );
    expect(task().claudeChatSessionId).toBe('claude-new');
    expect(task().codexChatThreadId).toBe('saved-thread');
  });

  it('starts Project chat on its front desk model and with consult; other chats on their own args', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    setStore('agents', 'agent-1', 'def', 'args', ['--model', 'opus', '--effort', 'xhigh']);
    setStore('tasks', 'kanban-agent-p1', { ...task(), id: 'kanban-agent-p1', projectId: 'p1' });
    const start = () =>
      mocks.invoke.mock.calls.find(
        (call) => call[0] === IPC.AgentChat && (call[1] as { action: string }).action === 'start',
      )?.[1];
    dispose = render(
      () => <AgentChatView task={store.tasks['kanban-agent-p1']} agentId="agent-1" active />,
      container,
    );
    await tick();
    expect(start()).toMatchObject({ model: 'sonnet', effort: 'low', consultTools: true });
    dispose();
    mocks.invoke.mockClear();
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(start()).toMatchObject({ model: 'opus', effort: 'xhigh', consultTools: false });
  });

  it('starts a Codex chat, new or resumed, on the model and level chosen for the task', async () => {
    // The New task picker writes its choice into the agent's args (see reviewerWithModel).
    setStore('agents', 'agent-1', 'def', 'args', [
      '--model',
      'gpt-5.5',
      '-c',
      'model_reasoning_effort="low"',
    ]);
    const start = () =>
      mocks.invoke.mock.calls.find(
        (call) => call[0] === IPC.AgentChat && (call[1] as { action: string }).action === 'start',
      )?.[1];
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(start()).toMatchObject({ threadId: 'saved-thread', model: 'gpt-5.5', effort: 'low' });
    dispose();
    mocks.invoke.mockClear();
    setStore('tasks', 'task-1', 'codexChatThreadId', undefined);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(start()).toMatchObject({ threadId: undefined, model: 'gpt-5.5', effort: 'low' });
  });

  it('starts on the CLI default when the agent args hold a model or level the chat cannot take', async () => {
    setStore('agents', 'agent-1', 'def', 'args', [
      '--model',
      'openai/gpt-5',
      '-c',
      'model_reasoning_effort="ludicrous"',
    ]);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(mocks.invoke).toHaveBeenCalledWith(
      IPC.AgentChat,
      expect.objectContaining({ action: 'start', model: undefined, effort: undefined }),
    );
  });

  it('remembers a Claude conversation that so far holds only ! commands', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(
      state({
        threadId: 'claude-shell',
        items: [
          {
            id: 's',
            kind: 'shell',
            text: 'On branch main',
            activity: {
              type: 'command',
              label: 'git status',
              command: 'git status',
              status: 'completed',
            },
          },
        ],
      }),
    );
    expect(task().claudeChatSessionId).toBe('claude-shell');
    expect(task().chatSessions).toContainEqual(
      expect.objectContaining({ threadId: 'claude-shell', title: '!git status' }),
    );
  });

  it('starts a fresh conversation and forgets the session it replaced', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Old' }] }));
    expect(task().codexChatThreadId).toBe('thread-1');
    setStore('agents', 'agent-1', 'canvasGuidanceGeneration', 0);
    // Losing a conversation is asked about first, and a refusal keeps it.
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    mocks.chatProps?.onNewChat?.();
    expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'stop',
      agentId: 'agent-1',
    });
    confirm.mockReturnValue(true);
    mocks.chatProps?.onNewChat?.();
    vi.unstubAllGlobals();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
        action: 'stop',
        agentId: 'agent-1',
      }),
    );
    expect(task().codexChatThreadId).toBeUndefined();
    expect(store.agents['agent-1'].chatState?.items).toEqual([]);
    // The new conversation never saw the canvas guidance the old one received.
    expect(store.agents['agent-1'].canvasGuidanceGeneration).toBeUndefined();
    // The replaced transcript leaves the screen right away, without a new frame.
    await vi.waitFor(() => expect(mocks.chatProps?.state.items).toEqual([]));
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        IPC.AgentChat,
        expect.objectContaining({ action: 'start', threadId: undefined }),
      ),
    );
  });

  it('applies a permission mode to the running Claude session and remembers it', async () => {
    setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
    setStore('agents', 'agent-1', 'def', 'command', 'claude');
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(
      state({
        permissionMode: 'default',
        permissionNote: 'Your settings use bypassPermissions, which…',
      }),
    );
    expect(container.querySelector('.codex-chat-note')?.textContent).toContain('bypassPermissions');
    expect(mocks.chatProps?.permissionMode).toBe('default');
    await mocks.chatProps?.onPermissionMode?.('auto');
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
        action: 'setPermissionMode',
        agentId: 'agent-1',
        permissionMode: 'auto',
      }),
    );
    expect(task().chatPermissionMode).toBe('auto');
  });

  it('offers no permission mode for Codex, which has no such control', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(mocks.chatProps?.onPermissionMode).toBeUndefined();
  });

  it('shows approvals without granting them and sends only the clicked decision', async () => {
    setStore(
      'agents',
      'agent-1',
      'chatState',
      state({ requests: [{ id: 4, since: 1, kind: 'approval', text: 'Run npm test?' }] }),
    );
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(mocks.chatProps?.state.requests[0].text).toBe('Run npm test?');
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      IPC.AgentChat,
      expect.objectContaining({ action: 'respond' }),
    );
    const decline = container.querySelector<HTMLButtonElement>('.mock-chat button');
    decline?.click();
    await tick();
    expect(mocks.invoke).toHaveBeenCalledWith(
      IPC.AgentChat,
      expect.objectContaining({
        action: 'respond',
        requestId: 4,
        decision: 'decline',
        note: 'Use pnpm',
      }),
    );
  });

  it('focuses the composer once connected when asked for focus while still connecting', async () => {
    let connected: (value?: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => (connected = resolve)));
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const promptFocus = mocks.registerFocusFn.mock.calls.find(([key]) => key === 'task-1:prompt');
    promptFocus?.[1]();
    mocks.channel?.onmessage?.(state());
    const chat = await tick();
    const focus = vi.fn();
    chat.onActions({ focus, focusRequest: () => false, send: async () => {} });
    await Promise.resolve();
    expect(chat.disabled).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    connected();
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
  });

  it('lets only a focused panel with a pending request claim the keyboard', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    // Nothing to answer: stay out of the focus business entirely.
    expect(mocks.chatProps?.active).toBe(false);
    const request = { id: 4, since: 1, kind: 'approval' as const, text: 'Run npm test?' };
    mocks.channel?.onmessage?.(state({ requests: [request] }));
    expect(mocks.chatProps?.active).toBe(true);
  });

  it('never lets a background task’s request pull focus out of the active one', async () => {
    const request = { id: 4, since: 1, kind: 'approval' as const, text: 'Run npm test?' };
    setStore('agents', 'agent-1', 'chatState', state({ requests: [request] }));
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active={false} />,
      container,
    );
    await tick();
    expect(mocks.chatProps?.state.requests).toHaveLength(1);
    expect(mocks.chatProps?.active).toBe(false);
  });

  it('takes appended text into the draft without leaving it marked as being typed', async () => {
    // Only the terminal prompt clears this flag; left set, it would hold back
    // staged notifications and show the task as waiting on a draft forever.
    setStore('tasks', 'task-1', { prefillPrompt: 'Terminal output', promptDraftActive: true });
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();

    expect(task().promptDraft).toBe('Terminal output');
    expect(task().promptDraftActive).toBe(false);
  });

  it('leaves the next draft intact when a send receipt arrives, even with identical text', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    const images = [{ name: 'shot.png', mediaType: 'image/png' as const, data: 'AAAA' }];
    mocks.sendPrompt.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(mocks.chatProps?.onSend('Fix tests', images)).rejects.toThrow('Disconnected');
    expect(task().promptDraft).toBe('Fix tests');
    mocks.chatProps?.onDraft('');
    const receipt = mocks.chatProps?.onSend('Fix tests', images);
    mocks.chatProps?.onDraft('Fix tests');
    await receipt;
    expect(mocks.sendPrompt).toHaveBeenCalledWith('task-1', 'agent-1', 'Fix tests', { images });
    expect(task().promptDraft).toBe('Fix tests');
    setStore('tasks', 'task-1', 'promptDraft', 'Newer typing');
    await mocks.chatProps?.onSend('Older message', []);
    expect(task().promptDraft).toBe('Newer typing');
  });

  it('hands a message the user sent from the composer to the memory, once it is sent', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.rememberFromPrompt.mockClear();
    mocks.sendPrompt.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(mocks.chatProps?.onSend('remember that we use pnpm', [])).rejects.toThrow();
    expect(mocks.rememberFromPrompt).not.toHaveBeenCalled();
    await mocks.chatProps?.onSend('remember that we use pnpm', []);
    expect(mocks.rememberFromPrompt).toHaveBeenCalledWith('task-1', 'remember that we use pnpm');
  });

  it('routes model choices and catalog refreshes to the same conversation', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    await mocks.chatProps?.onSelectModel('model-b', 'high');
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'selectModel',
      agentId: 'agent-1',
      model: 'model-b',
      reasoningEffort: 'high',
    });
    await mocks.chatProps?.onReloadModels();
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'models',
      agentId: 'agent-1',
    });
    mocks.channel?.onmessage?.(state({ model: 'model-b', reasoningEffort: 'high' }));
    expect(mocks.chatProps?.state.model).toBe('model-b');
    expect(mocks.chatProps?.state.reasoningEffort).toBe('high');
  });

  it('renders the newest frame and reopens on the transcript the store kept', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(
      state({ status: 'working', items: [{ id: 'a', kind: 'assistant', text: 'Thin' }] }),
    );
    const first = mocks.chatProps?.state.items[0];
    mocks.channel?.onmessage?.(
      state({
        items: [
          { id: 'a', kind: 'assistant', text: 'Thinking' },
          { id: 'b', kind: 'user', text: 'Go on' },
        ],
      }),
    );
    // The newest frame is what is on screen.
    expect(mocks.chatProps?.state.status).toBe('ready');
    expect(mocks.chatProps?.state.items.map((item) => item.text)).toEqual(['Thinking', 'Go on']);
    expect(container.querySelector('.mock-chat')?.textContent).toContain('Thinking Go on');
    // A growing message stays the same item, so its rendering updates in place.
    expect(mocks.chatProps?.state.items[0]).toBe(first);
    // Toggling the view away and back must not start from an empty transcript.
    dispose();
    mocks.chatProps = undefined;
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const remounted = await tick();
    expect(remounted.state.items.map((item) => item.text)).toEqual(['Thinking', 'Go on']);
  });

  it('passes model settings to the composer', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(state({ model: 'model-b', reasoningEffort: 'high' }));
    expect(mocks.chatProps?.state.model).toBe('model-b');
    expect(mocks.chatProps?.state.reasoningEffort).toBe('high');
  });

  it('retains a provider-scoped history and resumes the selected session', async () => {
    setStore('tasks', 'task-1', 'chatSessions', [
      { provider: 'codex', threadId: 'older-thread', title: 'Older conversation', updatedAt: 1 },
      { provider: 'claude', threadId: 'claude-thread', title: 'Claude conversation', updatedAt: 2 },
    ]);
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    mocks.channel?.onmessage?.(
      state({ items: [{ id: 'u', kind: 'user', text: 'Current conversation' }] }),
    );
    expect(task().chatSessions).toHaveLength(3);
    mocks.channel?.onmessage?.(
      state({ items: [{ id: 'u', kind: 'user', text: 'Current conversation' }] }),
    );
    expect(task().chatSessions).toHaveLength(3);
    // The open conversation and other providers' sessions are not offered.
    const history = mocks.chatProps?.history ?? [];
    expect(history.map((entry) => entry.title)).toEqual(['Older conversation']);
    // Switching loses nothing, so it is not confirmed.
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    history[0].open();
    vi.unstubAllGlobals();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        IPC.AgentChat,
        expect.objectContaining({ action: 'start', threadId: 'older-thread' }),
      ),
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('hides the chat toolbar and leaves focus and selections the user made in the chat', async () => {
    let focusPane: (() => void) | undefined;
    dispose = render(
      () => (
        <AgentChatView task={task()} agentId="agent-1" active onReady={(fn) => (focusPane = fn)} />
      ),
      container,
    );
    const chat = await tick();
    expect(chat.hideToolbar).toBe(true);
    const focusComposer = vi.fn();
    chat.onActions({
      focus: focusComposer,
      focusRequest: () => false,
      send: async () => {},
    });
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Copy me' }] }));
    // A click anywhere in the pane re-focuses it, which must not move a focused control
    container.querySelector<HTMLButtonElement>('.mock-chat button')?.focus();
    focusPane?.();
    expect(focusComposer).not.toHaveBeenCalled();
    // or drop the text the user is selecting to copy.
    (document.activeElement as HTMLElement | null)?.blur();
    const text = container.querySelector('.mock-chat p');
    if (!text) throw new Error('Missing transcript');
    window.getSelection()?.selectAllChildren(text);
    focusPane?.();
    expect(focusComposer).not.toHaveBeenCalled();
    window.getSelection()?.removeAllRanges();
    focusPane?.();
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });

  it('takes the keyboard back on a click that left it on the page', async () => {
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active onReady={() => {}} />,
      container,
    );
    const chat = await tick();
    const focusComposer = vi.fn();
    const focusRequest = vi.fn(() => false);
    chat.onActions({ focus: focusComposer, focusRequest, send: async () => {} });
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Copy me' }] }));
    const text = container.querySelector<HTMLElement>('.mock-chat p');
    const button = container.querySelector<HTMLButtonElement>('.mock-chat button');
    if (!text || !button) throw new Error('Missing transcript');

    const click = async (target: HTMLElement) => {
      target.click();
      await new Promise((resolve) => setTimeout(resolve));
    };

    // The browser blurs on mousedown, which happy-dom leaves out: nothing holds focus here.
    await click(text);
    expect(focusComposer).toHaveBeenCalledTimes(1);

    // A pending request comes first.
    focusRequest.mockReturnValueOnce(true);
    await click(text);
    expect(focusComposer).toHaveBeenCalledTimes(1);

    // The click that ends a drag must not drop the selected text, which a request's text
    // field would do too.
    focusRequest.mockClear();
    window.getSelection()?.selectAllChildren(text);
    await click(text);
    expect(focusRequest).not.toHaveBeenCalled();
    expect(focusComposer).toHaveBeenCalledTimes(1);

    // Clicking on selected text clears it, but only once the click is over.
    const clicked = click(text);
    window.getSelection()?.removeAllRanges();
    await clicked;
    expect(focusComposer).toHaveBeenCalledTimes(2);
    focusComposer.mockClear();

    // A clicked control keeps the focus the browser gave it, and so does what a click opened.
    button.focus();
    await click(button);
    const opened = document.createElement('input');
    document.body.append(opened);
    opened.focus();
    await click(text);
    opened.remove();
    expect(focusComposer).not.toHaveBeenCalled();

    // The host's cards sit inside the chat, but a click in one is no click in the chat.
    text.insertAdjacentHTML('afterend', '<div class="chat-cards"><p>Suggested task</p></div>');
    const card = container.querySelector<HTMLElement>('.chat-cards p');
    if (!card) throw new Error('Missing card');
    await click(card);
    expect(focusComposer).not.toHaveBeenCalled();
  });

  it('gives a click on text back to the answer or side question being written', async () => {
    dispose = render(
      () => <AgentChatView task={task()} agentId="agent-1" active onReady={() => {}} />,
      container,
    );
    const chat = await tick();
    const focusComposer = vi.fn();
    const focusRequest = vi.fn(() => true);
    chat.onActions({ focus: focusComposer, focusRequest, send: async () => {} });
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Copy me' }] }));
    const text = container.querySelector<HTMLElement>('.mock-chat p');
    if (!text) throw new Error('Missing transcript');
    text.insertAdjacentHTML(
      'afterend',
      `<section class="chat-request"><b>Approval</b><button>Allow once</button><input></section>
       <section class="chat-request"><button>Allow once</button><input id="second"></section>
       <aside class="chat-aside"><p>Side answer</p><textarea></textarea></aside>`,
    );
    const find = (selector: string) => {
      const element = container.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      return element;
    };
    const write = (selector: string, value: string) => {
      const field = find(selector) as HTMLInputElement | HTMLTextAreaElement;
      field.value = value;
      field.focus();
    };
    // The pane may focus a request on pointerdown; the browser's mousedown then moves focus
    // off plain text, which happy-dom leaves out.
    const press = async (target: HTMLElement) => {
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      if (document.activeElement === document.body) find('.chat-request button').focus();
      (document.activeElement as HTMLElement | null)?.blur();
      target.click();
      await new Promise((resolve) => setTimeout(resolve));
    };

    // Enter on the first request's default would approve it.
    write('#second', 'Use pnpm');
    await press(text);
    expect(document.activeElement).toBe(find('#second'));

    // Enter in the composer would send the follow-up to the agent, and Esc stop its turn.
    write('.chat-aside textarea', 'And why');
    await press(text);
    expect(document.activeElement).toBe(find('.chat-aside textarea'));

    // A selection still stays, and the field is remembered for the click after it.
    window.getSelection()?.selectAllChildren(text);
    await press(text);
    expect(document.activeElement).toBe(document.body);
    window.getSelection()?.removeAllRanges();
    await press(text);
    expect(document.activeElement).toBe(find('.chat-aside textarea'));
    expect(focusRequest).not.toHaveBeenCalled();

    // A click on a request is about that request, not the side question or another request.
    await press(find('.chat-request b'));
    expect(focusRequest).toHaveBeenCalledTimes(1);
    expect(focusRequest).toHaveBeenLastCalledWith(find('.chat-request b').parentElement);
    find('#second').focus();
    await press(find('.chat-request b'));
    expect(focusRequest).toHaveBeenCalledTimes(2);
    expect(focusRequest).toHaveBeenLastCalledWith(find('.chat-request b').parentElement);

    // With nothing typed there is nothing to protect.
    write('.chat-aside textarea', '');
    await press(text);
    expect(focusRequest).toHaveBeenCalledTimes(3);

    // Once the user has moved on to another control, a click goes to the request again.
    write('.chat-aside textarea', 'And why');
    find('.mock-chat > button').focus();
    await press(text);
    expect(focusRequest).toHaveBeenCalledTimes(4);

    // The field may be gone by the time the click is over.
    write('#second', 'Use pnpm');
    const pressed = press(text);
    find('#second').remove();
    await pressed;
    expect(focusRequest).toHaveBeenCalledTimes(5);

    // The side panel's own text leads to its own field, wherever focus was.
    await press(find('.chat-aside p'));
    expect(document.activeElement).toBe(find('.chat-aside textarea'));
    expect(focusComposer).not.toHaveBeenCalled();
  });

  it('enters the pane on a pending request, even over a selection', async () => {
    let focusPane: (() => void) | undefined;
    dispose = render(
      () => (
        <AgentChatView task={task()} agentId="agent-1" active onReady={(fn) => (focusPane = fn)} />
      ),
      container,
    );
    const chat = await tick();
    const focusComposer = vi.fn();
    const focusRequest = vi.fn(() => true);
    chat.onActions({
      focus: focusComposer,
      focusRequest,
      send: async () => {},
    });
    mocks.channel?.onmessage?.(state({ items: [{ id: 'a', kind: 'assistant', text: 'Copy me' }] }));
    const text = container.querySelector('.mock-chat p');
    if (!text) throw new Error('Missing transcript');
    window.getSelection()?.selectAllChildren(text);
    try {
      focusPane?.();
      expect(focusRequest).toHaveBeenCalledTimes(1);
      expect(focusComposer).not.toHaveBeenCalled();
    } finally {
      window.getSelection()?.removeAllRanges();
    }
  });

  it('lets the hidden prompt panel answer a pending request before the composer', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    const chat = await tick();
    const focusComposer = vi.fn();
    const focusRequest = vi.fn(() => true);
    chat.onActions({
      focus: focusComposer,
      focusRequest,
      send: async () => {},
    });
    const focusPrompt = mocks.registerFocusFn.mock.calls.find(
      ([key]) => key === 'task-1:prompt',
    )?.[1];
    // Alt+Down reaches the prompt row, which in chat mode is this pane.
    focusPrompt?.();
    expect(focusRequest).toHaveBeenCalledTimes(1);
    expect(focusComposer).not.toHaveBeenCalled();
    focusRequest.mockReturnValue(false);
    focusPrompt?.();
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });

  it('only exposes reconnect when the connection needs attention', async () => {
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    expect(container.textContent).not.toContain('Reconnect');
    mocks.channel?.onmessage?.(state({ status: 'closed' }));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Disconnected.');
    const reconnect = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Reconnect',
    );
    reconnect?.click();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenLastCalledWith(
        IPC.AgentChat,
        expect.objectContaining({ action: 'start' }),
      ),
    );
    expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'stop',
      agentId: 'agent-1',
    });
  });

  describe('errors', () => {
    const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? '';
    const failStart = () =>
      mocks.invoke.mockImplementation(async (_channel, args) => {
        if ((args as { action?: string }).action === 'start') throw new Error('Not signed in');
      });
    async function failToOpenFile() {
      mocks.openFileInEditor.mockRejectedValueOnce(new Error('File not found'));
      mocks.chatProps?.onOpenFile?.('src/gone.ts');
      await vi.waitFor(() => expect(alertText()).toContain('File not found'));
    }
    async function renderReadyChat() {
      dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
      await vi.waitFor(() => expect(mocks.chatProps?.disabled).toBe(false));
    }

    it('shows a failed file open in a ready chat without Reconnect', async () => {
      await renderReadyChat();
      await failToOpenFile();
      expect(alertText()).toBe('File not found');
    });

    it.each([
      ['prompt', () => mocks.chatProps?.onSubmit?.()],
      ['opened file', () => mocks.chatProps?.onOpenFile?.('src/app.ts')],
      ['opened document', () => mocks.chatProps?.onOpenFile?.('README.md')],
    ])('clears a failed file open with the next %s', async (_name, act) => {
      await renderReadyChat();
      await failToOpenFile();
      act();
      await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).toBeNull());
    });

    it('shows a failed reveal without Reconnect until the chat disconnects', async () => {
      await renderReadyChat();
      mocks.revealItemInDir.mockRejectedValueOnce(new Error('No such folder'));
      mocks.chatProps?.onOpenFile?.('/elsewhere/gone.csv');
      await vi.waitFor(() => expect(alertText()).toBe('No such folder'));
      mocks.channel?.onmessage?.(state({ status: 'closed' }));
      expect(alertText()).toContain('No such folderDisconnected.Reconnect');
    });

    it('keeps the newer error when an earlier file opens late', async () => {
      await renderReadyChat();
      let finishFirst = () => {};
      mocks.openFileInEditor.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finishFirst = resolve)),
      );
      const first = mocks.chatProps?.onOpenFile?.('src/app.ts') as unknown as Promise<void>;
      await failToOpenFile();
      finishFirst();
      await first;
      expect(alertText()).toBe('File not found');
    });

    it('says that a file is still to be created by an edit waiting for approval', async () => {
      const change = (path: string, removed: number) => ({ path, diff: '+a', added: 1, removed });
      setStore(
        'agents',
        'agent-1',
        'chatState',
        state({
          requests: [
            {
              id: 1,
              since: 1,
              kind: 'approval',
              text: 'Edit files',
              diffs: [change('/worktree/src/new.ts', 0), change('src/gone.ts', 1)],
            },
          ],
        }),
      );
      let exists = false;
      mocks.invoke.mockImplementation(async (channel) =>
        channel === IPC.CheckPathExists ? exists : undefined,
      );
      await renderReadyChat();
      mocks.chatProps?.onOpenFile?.('/worktree/src/new.ts');
      await vi.waitFor(() =>
        expect(alertText()).toBe(
          'src/new.ts does not exist yet. The edit waiting for approval would create it.',
        ),
      );
      expect(mocks.openFileInEditor).not.toHaveBeenCalled();
      // The answer decides about the file, so what was said about it no longer holds.
      container.querySelector<HTMLButtonElement>('.mock-chat button')?.click();
      expect(container.querySelector('[role="alert"]')).toBeNull();

      // The same kind of edit replaces a file that is there, which opens as any other.
      exists = true;
      mocks.chatProps?.onOpenFile?.('/worktree/src/new.ts');
      await vi.waitFor(() =>
        expect(mocks.openFileInEditor).toHaveBeenCalledWith(
          '/worktree',
          'src/new.ts',
          expect.anything(),
        ),
      );
      // One that removes lines expects its file, so a missing one is a plain failure.
      exists = false;
      await failToOpenFile();
      expect(alertText()).toBe('File not found');
    });

    it('shows a rejected permission mode without Reconnect', async () => {
      setStore('agents', 'agent-1', 'def', 'id', 'claude-code');
      await renderReadyChat();
      mocks.invoke.mockRejectedValueOnce(new Error('Mode refused'));
      await expect(mocks.chatProps?.onPermissionMode?.('auto')).rejects.toThrow('Mode refused');
      expect(alertText()).toBe('Mode refused');
    });

    it('offers Reconnect and the sign-in hint after a failed connection', async () => {
      failStart();
      await renderReadyChat();
      expect(alertText()).toBe(
        'Not signed inReconnectIf sign-in is needed, use Codex’s login flow in Terminal, then reconnect.',
      );
    });

    it('keeps the failed connection and its Reconnect beside a failed file open', async () => {
      failStart();
      await renderReadyChat();
      await failToOpenFile();
      expect(alertText()).toContain('Not signed inReconnect');
      mocks.chatProps?.onOpenFile?.('src/app.ts');
      await vi.waitFor(() => expect(alertText()).not.toContain('File not found'));
      expect(alertText()).toContain('Not signed inReconnect');
    });

    it('drops a failed first prompt’s error once a prompt sent by hand arrives', async () => {
      setStore('tasks', 'task-1', { initialPrompt: 'Original request', promptDraft: '' });
      mocks.sendPrompt.mockRejectedValueOnce(new Error('Send failed'));
      await renderReadyChat();
      expect(alertText()).toContain('Send failedReconnect');
      await mocks.chatProps?.onSend('Original request', []);
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });
  });

  it('interrupts the running turn', async () => {
    setStore('agents', 'agent-1', 'chatState', state({ status: 'working' }));
    dispose = render(() => <AgentChatView task={task()} agentId="agent-1" active />, container);
    await tick();
    await mocks.chatProps?.onStop();
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'interrupt',
      agentId: 'agent-1',
    });
  });
});
