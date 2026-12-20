// HTTP access control + validation for the mobile task-diff route
// (GET /api/mobile/tasks/:taskId/diff) and the task-image route beside it:
// readable by the view-only and paired phone tokens, like notes, and by nothing else.
// The task-file route can name any source file, so it takes the paired token only.

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import http from 'node:http';
import type { RemoteTaskDiff, RemoteTaskFile, RemoteTaskImage } from './protocol.js';

vi.mock('../ipc/pty.js', () => ({
  writeToAgent: vi.fn(),
  resizeAgent: vi.fn(),
  killAgent: vi.fn(),
  subscribeToAgent: vi.fn(),
  subscribeToAgentRendered: vi.fn(() => null),
  unsubscribeFromAgent: vi.fn(),
  getAgentScrollback: vi.fn(() => null),
  getActiveAgentIds: vi.fn(() => []),
  getAgentMeta: vi.fn(() => null),
  getAgentCols: vi.fn(() => 80),
  getAgentRows: vi.fn(() => 24),
  onPtyEvent: vi.fn(() => vi.fn()),
}));

const { startRemoteServer } = await import('./server.js');

type StartOpts = Parameters<typeof startRemoteServer>[0];

let port = 0;
let mobileToken = '';
let coordinatorToken = '';
let subtaskToken = '';
let generatePin: () => { pin: string; expiresAt: number };
let stop: () => Promise<void>;
let getTaskDiff: Mock<(taskId: string) => Promise<RemoteTaskDiff>>;

async function start(extra: Partial<StartOpts> = {}): Promise<void> {
  const srv = await startRemoteServer({
    port: 0,
    host: '127.0.0.1',
    staticDir: '/nonexistent',
    getTaskName: (id) => id,
    getAgentStatus: () => ({ status: 'exited', exitCode: null, lastLine: '' }),
    getCoordinator: () => null,
    getTaskDiff,
    ...extra,
  });
  port = srv.port;
  mobileToken = srv.mobileToken;
  coordinatorToken = srv.token;
  subtaskToken = srv.subtaskToken;
  generatePin = srv.generatePairingPin;
  stop = srv.stop;
}

/** Elevate the mobile token to a paired one via the desktop PIN. */
async function pair(): Promise<string> {
  const { pin } = generatePin();
  const res = await request('POST', '/api/pair/verify', { token: mobileToken, body: { pin } });
  expect(res.status).toBe(201);
  return (res.json as { token: string }).token;
}

beforeEach(() => {
  getTaskDiff = vi.fn(async (_taskId: string) => ({
    diff: 'diff --git a/x b/x',
    truncated: false,
  }));
});

afterEach(async () => {
  await stop();
});

interface Res {
  status: number;
  json: unknown;
}

/** Raw HTTP request so the exact (possibly malformed) path reaches the server. */
function request(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let payload: string | undefined;
    if (opts.body !== undefined) {
      payload = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      headers['Content-Type'] = 'application/json';
    }
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json: unknown = undefined;
        try {
          json = data ? JSON.parse(data) : undefined;
        } catch {
          json = data;
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const PATH = '/api/mobile/tasks/task-1/diff';

describe('GET /api/mobile/tasks/:taskId/diff', () => {
  beforeEach(() => start());

  it('returns 401 without a token', async () => {
    expect((await request('GET', PATH)).status).toBe(401);
    expect(getTaskDiff).not.toHaveBeenCalled();
  });

  it('returns 403 for coordinator and subtask tokens', async () => {
    for (const token of [coordinatorToken, subtaskToken]) {
      expect((await request('GET', PATH, { token })).status).toBe(403);
    }
    expect(getTaskDiff).not.toHaveBeenCalled();
  });

  it('returns the diff for the view-only and paired tokens', async () => {
    for (const token of [mobileToken, await pair()]) {
      const res = await request('GET', PATH, { token });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ diff: 'diff --git a/x b/x', truncated: false });
    }
    expect(getTaskDiff).toHaveBeenCalledWith('task-1');
  });

  it('passes the unsupported flag through for a task with no branch', async () => {
    // A 'none' task edits the project folder in place, so the desktop answers
    // with an empty diff and this flag rather than an error.
    getTaskDiff.mockResolvedValueOnce({ diff: '', truncated: false, unsupported: true });
    const res = await request('GET', PATH, { token: mobileToken });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ diff: '', truncated: false, unsupported: true });
  });

  it('rejects a malformed escape and prototype keys', async () => {
    for (const id of ['%', '__proto__']) {
      const res = await request('GET', `/api/mobile/tasks/${id}/diff`, { token: mobileToken });
      expect(res.status).toBe(400);
    }
    expect(getTaskDiff).not.toHaveBeenCalled();
  });

  it('returns 405 for writes', async () => {
    expect((await request('POST', PATH, { token: await pair(), body: {} })).status).toBe(405);
  });
});

describe('GET /api/mobile/tasks/:taskId/image', () => {
  const IMAGE = '/api/mobile/tasks/task-1/image?path=shots%2Fhome.png';
  let getTaskImage: Mock<(taskId: string, filePath: string) => Promise<string>>;
  let listTaskImages: Mock<(taskId: string) => Promise<RemoteTaskImage[]>>;
  beforeEach(() => {
    getTaskImage = vi.fn(async () => 'data:image/png;base64,AQID');
    listTaskImages = vi.fn(async () => [{ path: 'shots/home.png', modifiedAt: 1 }]);
    return start({ getTaskImage, listTaskImages });
  });

  it('lists the task folder images for the view-only and paired tokens', async () => {
    for (const token of [mobileToken, await pair()]) {
      const res = await request('GET', '/api/mobile/tasks/task-1/images', { token });
      expect(res).toEqual({
        status: 200,
        json: { images: [{ path: 'shots/home.png', modifiedAt: 1 }] },
      });
    }
    const res = await request('GET', '/api/mobile/tasks/task-1/images', { token: subtaskToken });
    expect(res.status).toBe(403);
    expect(listTaskImages).toHaveBeenCalledTimes(2);
    expect(listTaskImages).toHaveBeenCalledWith('task-1');
  });

  it('returns the image for the view-only and paired tokens', async () => {
    for (const token of [mobileToken, await pair()]) {
      const res = await request('GET', IMAGE, { token });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ dataUrl: 'data:image/png;base64,AQID' });
    }
    expect(getTaskImage).toHaveBeenCalledWith('task-1', 'shots/home.png');
  });

  it('refuses coordinator and subtask tokens and requests without a token', async () => {
    expect((await request('GET', IMAGE)).status).toBe(401);
    for (const token of [coordinatorToken, subtaskToken]) {
      expect((await request('GET', IMAGE, { token })).status).toBe(403);
    }
    expect(getTaskImage).not.toHaveBeenCalled();
  });

  it('rejects a missing path, a malformed task id and writes', async () => {
    const token = mobileToken;
    expect((await request('GET', '/api/mobile/tasks/task-1/image', { token })).status).toBe(400);
    expect((await request('GET', '/api/mobile/tasks/%/image?path=a.png', { token })).status).toBe(
      400,
    );
    expect((await request('POST', IMAGE, { token, body: {} })).status).toBe(405);
    expect(getTaskImage).not.toHaveBeenCalled();
  });

  it('passes a refusal through as its message', async () => {
    getTaskImage.mockRejectedValueOnce(new Error('Only images inside the task folder'));
    const res = await request('GET', IMAGE, { token: mobileToken });
    expect(res).toEqual({ status: 400, json: { error: 'Only images inside the task folder' } });
  });
});

describe('GET /api/mobile/tasks/:taskId/file', () => {
  const FILE = '/api/mobile/tasks/task-1/file?path=docs%2Fplan.md';
  let getTaskFile: Mock<(taskId: string, filePath: string) => Promise<RemoteTaskFile>>;
  beforeEach(() => {
    getTaskFile = vi.fn(async () => ({ content: '# Plan', truncated: false }));
    return start({ getTaskFile });
  });

  it('returns the file for the paired token', async () => {
    const res = await request('GET', FILE, { token: await pair() });
    expect(res).toEqual({ status: 200, json: { content: '# Plan', truncated: false } });
    expect(getTaskFile).toHaveBeenCalledWith('task-1', 'docs/plan.md');
  });

  it('refuses the view-only, coordinator and subtask tokens and requests without one', async () => {
    expect((await request('GET', FILE)).status).toBe(401);
    for (const token of [mobileToken, coordinatorToken, subtaskToken]) {
      expect((await request('GET', FILE, { token })).status).toBe(403);
    }
    expect(getTaskFile).not.toHaveBeenCalled();
  });

  it('rejects a missing path, a malformed task id and writes', async () => {
    const token = await pair();
    for (const path of ['task-1/file', '%/file?path=a.md', '__proto__/file?path=a.md']) {
      expect((await request('GET', `/api/mobile/tasks/${path}`, { token })).status).toBe(400);
    }
    expect((await request('POST', FILE, { token, body: {} })).status).toBe(405);
    expect(getTaskFile).not.toHaveBeenCalled();
  });

  it('passes a refusal through as its message', async () => {
    getTaskFile.mockRejectedValueOnce(new Error('This file may hold secrets'));
    const res = await request('GET', FILE, { token: await pair() });
    expect(res).toEqual({ status: 400, json: { error: 'This file may hold secrets' } });
  });
});
