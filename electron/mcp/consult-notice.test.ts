import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ipc/pty.js', () => ({
  getAgentPromptSnapshot: vi.fn(),
  getAgentInputBlocker: vi.fn(),
  writeAgentPrompt: vi.fn(),
}));
vi.mock('../shared/prompt-detect.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/prompt-detect.js')>()),
  getAgentPromptReadiness: vi.fn(),
}));
vi.mock('../log.js', () => ({ warn: vi.fn() }));

import { getAgentInputBlocker, getAgentPromptSnapshot, writeAgentPrompt } from '../ipc/pty.js';
import { getAgentPromptReadiness } from '../shared/prompt-detect.js';
import { deliverConsultNotice } from './consult-notice.js';
import { ConsultService } from './consult.js';
import { consultNoticeText } from '../shared/consult.js';
import { linkChatSession } from '../chat/peer-sessions.js';
import type { AgentChat } from '../chat/types.js';
import type { AgentChatState } from '../shared/agent-chat-types.js';

const NOTICE = {
  agentId: 'a1',
  text: '[Parallel Code] Codex answered your consult c1.',
  outlivesSession: false,
};

function service(notice = { ...NOTICE }): ConsultService {
  let pending = true;
  return {
    pendingNotice: vi.fn(() => (pending ? notice : null)),
    setNotice: vi.fn(() => {
      pending = false;
    }),
  } as unknown as ConsultService;
}

function readyTerminal(ready = true) {
  vi.mocked(getAgentPromptSnapshot).mockReturnValue({
    text: '> ',
    bracketedPaste: true,
    alternateScreen: false,
  });
  vi.mocked(getAgentPromptReadiness).mockReturnValue(
    ready
      ? { ready: true, reason: 'ready', tail: '> ' }
      : { ready: false, reason: 'busy', tail: '' },
  );
  vi.mocked(getAgentInputBlocker).mockReturnValue(null);
}

beforeEach(() => vi.clearAllMocks());

describe('consultNoticeText', () => {
  it('types a failure reason without escape sequences or line breaks', () => {
    const text = consultNoticeText({
      id: 'c1',
      agent: 'codex',
      state: 'failed',
      error: '\x1b[31mError:\x1b[0m bad\x1b[201~\rnext\x07',
    });
    expect(text).toBe('[Parallel Code] Your consult c1 with Codex failed: Error: bad next');
  });
});

describe('deliverConsultNotice', () => {
  it('discards a readiness streak when the task closes without another poll', async () => {
    const s = new ConsultService({
      run: vi.fn(),
      cancel: vi.fn(),
      resolve: async () => ({ cwd: '/task' }),
      isTaskClosing: () => false,
      changed: vi.fn(),
      newId: () => 'reused',
    });
    const start = async () => {
      await s.start(
        { taskId: 'task', agentId: 'a1' },
        { agent: 'codex', question: 'Ready?', requestId: 'req' },
      );
      s.cancel('task', 'reused', 'user');
    };
    readyTerminal();
    vi.mocked(writeAgentPrompt).mockResolvedValue(true);
    await start();
    await deliverConsultNotice(s, 'reused', 0);
    s.closeTask('task');
    await start();
    for (const now of [700, 1_400, 1_500]) await deliverConsultNotice(s, 'reused', now);
    expect(writeAgentPrompt).not.toHaveBeenCalled();
    await deliverConsultNotice(s, 'reused', 2_200);
    expect(writeAgentPrompt).toHaveBeenCalledOnce();
  });

  it('types the notice only after the prompt stayed ready for 1.5 seconds', async () => {
    const s = service();
    readyTerminal();
    vi.mocked(writeAgentPrompt).mockResolvedValue(true);
    await deliverConsultNotice(s, 'c-ready', 0);
    await deliverConsultNotice(s, 'c-ready', 1_000);
    expect(writeAgentPrompt).not.toHaveBeenCalled();
    await deliverConsultNotice(s, 'c-ready', 1_500);
    expect(writeAgentPrompt).toHaveBeenCalledWith(
      'a1',
      NOTICE.text,
      expect.any(Function),
      expect.any(Function),
    );
    expect(s.setNotice).toHaveBeenCalledWith('c-ready', 'delivered');
  });

  it.each([false, true])(
    'can submit a pasted notice after a read unless the task is closing (closing=%s)',
    async (closing) => {
      let isClosing = false;
      const s = new ConsultService({
        resolve: async () => ({ cwd: '/work/tree' }),
        run: (_run, send) => send({ type: 'done', exitCode: 1 }),
        isTaskClosing: () => isClosing,
        cancel: vi.fn(),
        changed: vi.fn(),
      });
      const caller = { taskId: 't1', agentId: 'a1' };
      const { consultId } = await s.start(caller, {
        agent: 'codex',
        question: 'Review?',
        requestId: 'r1',
      });
      readyTerminal();
      let submitted = false;
      vi.mocked(writeAgentPrompt).mockImplementationOnce(async (_id, _text, assertCurrent) => {
        assertCurrent();
        await s.result(caller, consultId);
        isClosing = closing;
        assertCurrent();
        submitted = true;
        return true;
      });
      for (const now of [0, 1000, 1500]) await deliverConsultNotice(s, consultId, now);
      expect(writeAgentPrompt).toHaveBeenCalledOnce();
      expect(submitted).toBe(!closing);
    },
  );

  it('restarts the wait when the agent gets busy again', async () => {
    const s = service();
    readyTerminal();
    await deliverConsultNotice(s, 'c-busy', 0);
    readyTerminal(false);
    await deliverConsultNotice(s, 'c-busy', 1_000);
    readyTerminal();
    await deliverConsultNotice(s, 'c-busy', 2_000);
    await deliverConsultNotice(s, 'c-busy', 3_000);
    expect(writeAgentPrompt).not.toHaveBeenCalled();
  });

  it('starts the wait again after polls stopped, as while the user had a draft', async () => {
    const s = service();
    readyTerminal();
    await deliverConsultNotice(s, 'c-gap', 0);
    await deliverConsultNotice(s, 'c-gap', 500);
    await deliverConsultNotice(s, 'c-gap', 5_000);
    expect(writeAgentPrompt).not.toHaveBeenCalled();
    await deliverConsultNotice(s, 'c-gap', 5_500);
    await deliverConsultNotice(s, 'c-gap', 6_000);
    await deliverConsultNotice(s, 'c-gap', 6_500);
    expect(writeAgentPrompt).toHaveBeenCalledTimes(1);
  });

  it('drops the notice when the asking session has ended', async () => {
    const s = service();
    vi.mocked(getAgentPromptSnapshot).mockReturnValue(null);
    await deliverConsultNotice(s, 'c-gone', 0);
    expect(s.setNotice).toHaveBeenCalledWith('c-gone', 'dropped');
  });

  it('keeps the notice of a consult cancelled by a close for a restarted agent', async () => {
    const s = service({ ...NOTICE, outlivesSession: true });
    vi.mocked(getAgentPromptSnapshot).mockReturnValue(null);
    await deliverConsultNotice(s, 'c-closed', 0);
    expect(s.setNotice).not.toHaveBeenCalled();

    readyTerminal();
    vi.mocked(writeAgentPrompt).mockResolvedValue(true);
    await deliverConsultNotice(s, 'c-closed', 1_000);
    await deliverConsultNotice(s, 'c-closed', 2_000);
    await deliverConsultNotice(s, 'c-closed', 2_500);
    expect(s.setNotice).toHaveBeenCalledWith('c-closed', 'delivered');
  });

  it('marks a write that threw as failed and never retries it', async () => {
    const s = service();
    readyTerminal();
    vi.mocked(writeAgentPrompt).mockRejectedValue(new Error('terminal changed'));
    await deliverConsultNotice(s, 'c-fail', 0);
    await deliverConsultNotice(s, 'c-fail', 1_000);
    await deliverConsultNotice(s, 'c-fail', 2_000);
    expect(s.setNotice).toHaveBeenCalledWith('c-fail', 'failed');
    await deliverConsultNotice(s, 'c-fail', 4_000);
    await deliverConsultNotice(s, 'c-fail', 6_000);
    expect(writeAgentPrompt).toHaveBeenCalledTimes(1);
  });

  describe('to a Chat view session', () => {
    const unlinks: Array<() => void> = [];
    afterEach(() => {
      for (const unlink of unlinks.splice(0)) unlink();
    });
    function chat(status: AgentChatState['status'], send = vi.fn(async () => {})) {
      const state: AgentChatState = { status, items: [], requests: [] };
      unlinks.push(
        linkChatSession(NOTICE.agentId, () => ({ state, send }) as unknown as AgentChat),
      );
      return { state, send };
    }

    it('sends the notice as a message once the chat is idle, with no settling time', async () => {
      const s = service();
      const c = chat('working');
      await deliverConsultNotice(s, 'c-chat', 0);
      expect(c.send).not.toHaveBeenCalled();
      expect(s.setNotice).not.toHaveBeenCalled();
      c.state.status = 'ready';
      await deliverConsultNotice(s, 'c-chat', 500);
      expect(c.send).toHaveBeenCalledWith(NOTICE.text);
      expect(s.setNotice).toHaveBeenCalledWith('c-chat', 'delivered');
      // It never needed a terminal, so it was neither typed nor dropped.
      expect(getAgentPromptSnapshot).not.toHaveBeenCalled();
      expect(writeAgentPrompt).not.toHaveBeenCalled();
    });

    it('tells a restarted chat only about consults cancelled by a close', async () => {
      const s = new ConsultService({
        run: vi.fn(),
        cancel: vi.fn(),
        resolve: async () => ({ cwd: '/task' }),
        isTaskClosing: () => false,
        changed: (_id, views) => structuredClone(views),
      });
      const c = chat('ready');
      const start = (requestId: string) =>
        s.start(
          { taskId: 'task', agentId: NOTICE.agentId },
          { agent: 'codex', question: 'Ready?', requestId },
        );
      const user = await start('first');
      const close = await start('second');
      s.cancel('task', user.consultId, 'user');
      s.cancelForClose('task');
      c.state.status = 'closed';
      unlinks.splice(0).forEach((unlink) => unlink());
      vi.mocked(getAgentPromptSnapshot).mockReturnValue(null);
      await deliverConsultNotice(s, close.consultId, 0);
      expect(s.pendingNotice(close.consultId)).not.toBeNull();

      c.state.status = 'ready';
      await deliverConsultNotice(s, user.consultId, 500);
      await deliverConsultNotice(s, close.consultId, 500);
      expect(c.send).toHaveBeenCalledOnce();
      expect(c.send).toHaveBeenCalledWith(expect.stringContaining(close.consultId));
      expect(s.list('task')).toMatchObject([
        { id: user.consultId, notice: 'dropped' },
        { id: close.consultId, notice: 'delivered' },
      ]);
    });

    it('waits while the chat asks the user something', async () => {
      const s = service();
      const c = chat('ready');
      c.state.requests.push({} as AgentChatState['requests'][number]);
      await deliverConsultNotice(s, 'c-asking', 0);
      expect(c.send).not.toHaveBeenCalled();
    });

    it('marks a send that threw as failed and never retries it', async () => {
      const s = service();
      const c = chat(
        'ready',
        vi.fn(async () => Promise.reject(new Error('stopped'))),
      );
      await deliverConsultNotice(s, 'c-chat-fail', 0);
      await deliverConsultNotice(s, 'c-chat-fail', 1_000);
      expect(s.setNotice).toHaveBeenCalledWith('c-chat-fail', 'failed');
      expect(c.send).toHaveBeenCalledOnce();
    });
  });
});
