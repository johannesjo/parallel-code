import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { App } from './App';
import { reconnect } from './ws';
import type { RemoteAgent } from '../../electron/remote/protocol';

// The task screen's terminal is beside the point here: only how it was asked to open.
vi.mock('./ChatDetail', () => ({
  ChatDetail: (props: { agentId: string; projectChat?: string; onNeedsPairing: () => void }) => (
    <button class="stub-chat" onClick={() => props.onNeedsPairing()}>
      {props.projectChat ? `Project chat of ${props.projectChat}` : props.agentId}
    </button>
  ),
}));
vi.mock('./AgentDetail', () => ({
  AgentDetail: (props: { takeStartOnFinish: () => string | undefined; onBack: () => void }) => {
    // eslint-disable-next-line solid/reactivity -- taken once on mount, as AgentDetail does
    const step = props.takeStartOnFinish() ?? 'plain';
    return (
      <button class="stub-detail" onClick={() => props.onBack()}>
        {step}
      </button>
    );
  },
}));

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static current: Socket;
  readyState = Socket.OPEN;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    Socket.current = this;
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  authenticate() {
    this.onmessage?.({ data: JSON.stringify({ type: 'agents', list: [] }) });
  }
  rejectAuthentication() {
    this.close();
    this.onclose?.({ code: 4001 });
  }
}

let host: HTMLDivElement;
let dispose: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('parallel-code-token', 'view-only');
  window.history.replaceState({}, '', '/');
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  reconnect();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function mount() {
  dispose = render(() => <App />, host);
}
function isPairing() {
  return host.querySelector('input[autocomplete="one-time-code"]') !== null;
}

describe('automatic pairing on mobile', () => {
  it.each(['visibilitychange', 'online', 'pageshow'])(
    'replaces an apparently open socket when the app resumes via %s',
    (eventType) => {
      localStorage.setItem('parallel-code-paired-token', 'remembered');
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      mount();
      const suspended = Socket.current;
      suspended.authenticate();
      const event = new Event(eventType);
      if (eventType === 'pageshow') Object.defineProperty(event, 'persisted', { value: true });
      (eventType === 'visibilitychange' ? document : window).dispatchEvent(event);
      expect(suspended.readyState).toBe(3);
      expect(Socket.current).not.toBe(suspended);
      Socket.current.authenticate();
      expect(isPairing()).toBe(false);
    },
  );

  it('shows connection setup when a new shortcut has no saved credentials', () => {
    localStorage.clear();
    mount();
    expect(host.textContent).toContain('Connect');
    expect(host.querySelector('input')).not.toBeNull();
    expect(isPairing()).toBe(false);
  });

  it('opens code entry for an unpaired phone even after a previous viewing-only choice', () => {
    localStorage.setItem('parallel-mobile:view-only', 'true');
    mount();
    expect(isPairing()).toBe(true);
  });

  it('leaves an authenticated remembered phone in the app', () => {
    localStorage.setItem('parallel-code-paired-token', 'remembered');
    mount();
    Socket.current.authenticate();
    expect(isPairing()).toBe(false);
  });

  it('opens code entry when a stale paired credential falls back to viewing', async () => {
    localStorage.setItem('parallel-code-paired-token', 'expired');
    mount();
    expect(isPairing()).toBe(false);
    Socket.current.rejectAuthentication();
    await vi.advanceTimersByTimeAsync(0);
    Socket.current.authenticate();
    expect(isPairing()).toBe(true);
  });

  it('respects viewing-only for this visit and offers pairing again on the next visit', () => {
    mount();
    Socket.current.authenticate();
    const cancel = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Continue viewing only',
    );
    if (!cancel) throw new Error('Missing viewing-only button');
    cancel.click();
    expect(isPairing()).toBe(false);
    reconnect();
    Socket.current.authenticate();
    expect(isPairing()).toBe(false);
    dispose();
    mount();
    expect(isPairing()).toBe(true);
  });
});

it('returns to the chat that asked for pairing once the phone is paired', async () => {
  window.history.replaceState({}, '', '/#task=t1');
  const agent: RemoteAgent = {
    agentId: 'a1',
    taskId: 't1',
    taskName: 'Fix the dates',
    status: 'running',
    exitCode: null,
    lastLine: '',
    attention: 'needs_input',
    kind: 'chat',
  };
  const list = JSON.stringify({ type: 'agents', list: [agent] });
  const press = (text: string) =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === text)?.click();
  const chat = () => host.querySelector<HTMLButtonElement>('.stub-chat');
  mount();
  Socket.current.onmessage?.({ data: list });
  press('Continue viewing only');
  await vi.waitFor(() => expect(chat()?.textContent).toBe('a1'));
  chat()?.click();
  expect(isPairing()).toBe(true);

  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ token: 'paired' })),
  );
  const pin = host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]');
  if (!pin) throw new Error('Missing pairing code field');
  pin.value = '123456';
  pin.dispatchEvent(new Event('input', { bubbles: true }));
  host.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(host.textContent).toContain('You’re ready to go'));
  Socket.current.onmessage?.({ data: list });
  press('Continue to your work');
  expect(chat()?.textContent).toBe('a1');
});

it('does not call a task stopped before the computer has answered', () => {
  localStorage.setItem('parallel-code-paired-token', 'remembered');
  window.history.replaceState({}, '', '/#task=closed');
  mount();
  expect(host.textContent).toContain('Waiting for your computer');
  expect(host.textContent).not.toContain('Task is not running');
  Socket.current.authenticate();
  expect(host.textContent).toContain('Task is not running');
});

describe('Finish from a board card', () => {
  it('opens the task on Finish once, and plainly when opened again', () => {
    localStorage.setItem('parallel-code-paired-token', 'remembered');
    mount();
    const agent: RemoteAgent = {
      agentId: 'a1',
      taskId: 't1',
      taskName: 'Reviewed',
      status: 'running',
      exitCode: null,
      lastLine: '',
      attention: 'idle',
      lane: 'ready',
    };
    Socket.current.onmessage?.({ data: JSON.stringify({ type: 'agents', list: [agent] }) });
    const button = (text: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === text);
    button('Merge')?.click();
    expect(host.querySelector('.stub-detail')?.textContent).toBe('finish');
    // The desktop switching the task to chat and back remounts the screen without Finish.
    const send = (kind?: 'chat') =>
      Socket.current.onmessage?.({
        data: JSON.stringify({ type: 'agents', list: [{ ...agent, kind }] }),
      });
    send('chat');
    send();
    expect(host.querySelector('.stub-detail')?.textContent).toBe('plain');
    host.querySelector<HTMLButtonElement>('.stub-detail')?.click();
    // Returning through history remounts the task screen; Finish was a one-time ask.
    window.history.pushState({}, '', '/#task=t1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(host.querySelector('.stub-detail')?.textContent).toBe('plain');
    host.querySelector<HTMLButtonElement>('.stub-detail')?.click();
    host.querySelector<HTMLButtonElement>('.agent-card-title')?.click();
    expect(host.querySelector('.stub-detail')?.textContent).toBe('plain');
  });

  it("opens a Done card's Close on the close step", () => {
    localStorage.setItem('parallel-code-paired-token', 'remembered');
    mount();
    const agent: RemoteAgent = {
      agentId: 'a1',
      taskId: 't1',
      taskName: 'Merged',
      status: 'running',
      exitCode: null,
      lastLine: '',
      attention: 'idle',
      lane: 'done',
    };
    Socket.current.onmessage?.({ data: JSON.stringify({ type: 'agents', list: [agent] }) });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Close')?.click();
    expect(host.querySelector('.stub-detail')?.textContent).toBe('close');
  });
});

it('opens Project chat as the conversation it is, and follows it to its terminal', async () => {
  vi.useRealTimers();
  localStorage.setItem('parallel-code-paired-token', 'remembered');
  mount();
  const chat: RemoteAgent = {
    agentId: 'planner',
    taskId: 'kanban-agent-p1',
    taskName: 'Project chat',
    status: 'running',
    exitCode: null,
    lastLine: 'The docs go first.',
    attention: 'idle',
    kind: 'chat',
    projectChat: 'p1',
  };
  const list = (agent: RemoteAgent) =>
    Socket.current.onmessage?.({ data: JSON.stringify({ type: 'agents', list: [agent] }) });
  list(chat);
  expect(host.querySelector('.agent-preview')?.textContent).toBe('The docs go first.');
  host.querySelector<HTMLButtonElement>('.agent-card-title')?.click();
  // The chat screen loads on first use.
  await vi.waitFor(() =>
    expect(host.querySelector('.stub-chat')?.textContent).toBe('Project chat of p1'),
  );
  list({ ...chat, kind: undefined });
  expect(host.querySelector('.stub-chat')).toBeNull();
  expect(host.querySelector('.stub-detail')).not.toBeNull();
});
