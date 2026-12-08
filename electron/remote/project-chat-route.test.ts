// HTTP access control + validation for a paired phone's message to Project chat
// (POST /api/mobile/project-chat). Only a paired phone may send; the text
// reaches the renderer cleaned, and only the renderer's status and reason come back.

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import http from 'node:http';
import type { RemoteProjectChatSendResult } from './protocol.js';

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

let port = 0;
let mobileToken = '';
let coordinatorToken = '';
let generatePin: () => { pin: string; expiresAt: number };
let stop: () => Promise<void>;
let send: Mock<(req: { projectId: string; text: string }) => Promise<RemoteProjectChatSendResult>>;

beforeEach(async () => {
  send = vi.fn(async () => ({ status: 'sending' as const }));
  const srv = await startRemoteServer({
    port: 0,
    host: '127.0.0.1',
    staticDir: '/nonexistent',
    getTaskName: (id) => id,
    getAgentStatus: () => ({ status: 'exited', exitCode: null, lastLine: '' }),
    getCoordinator: () => null,
    sendToProjectChatFromMobile: send,
  });
  port = srv.port;
  mobileToken = srv.mobileToken;
  coordinatorToken = srv.token;
  generatePin = srv.generatePairingPin;
  stop = srv.stop;
});

afterEach(async () => {
  await stop();
});

function request(
  method: string,
  token: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: '/api/mobile/project-chat',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload !== undefined && { 'Content-Type': 'application/json' }),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : undefined }),
        );
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function pair(): Promise<string> {
  const { pin } = generatePin();
  const res = await new Promise<{ status: number; json: unknown }>((resolve, reject) => {
    const payload = JSON.stringify({ pin });
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/pair/verify',
        headers: { Authorization: `Bearer ${mobileToken}`, 'Content-Type': 'application/json' },
      },
      (r) => {
        let data = '';
        r.on('data', (chunk) => (data += chunk));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, json: JSON.parse(data) }));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
  expect(res.status).toBe(201);
  return (res.json as { token: string }).token;
}

describe('POST /api/mobile/project-chat', () => {
  it('takes messages from a paired phone only', async () => {
    const message = { projectId: 'p1', text: 'How is the login fix going?' };
    expect((await request('POST', mobileToken, message)).status).toBe(403);
    expect((await request('POST', coordinatorToken, message)).status).toBe(403);
    expect(send).not.toHaveBeenCalled();

    const paired = await pair();
    expect(await request('POST', paired, message)).toEqual({
      status: 200,
      json: { status: 'sending' },
    });
    expect(send).toHaveBeenCalledWith(message);
    expect((await request('GET', paired)).status).toBe(405);
  });

  it('keeps line breaks, drops other control characters, and refuses what is not a message', async () => {
    const paired = await pair();
    await request('POST', paired, { projectId: 'p1', text: '  Line one\r\nLine\ttwo\u001b[31m  ' });
    expect(send).toHaveBeenLastCalledWith({ projectId: 'p1', text: 'Line one\nLine two [31m' });

    for (const body of [
      { projectId: 'p1', text: '   ' },
      { projectId: 'p1', text: 'x'.repeat(4001) },
      { projectId: 'p1' },
      { projectId: '__proto__', text: 'Hi' },
      { projectId: '', text: 'Hi' },
      { text: 'Hi' },
    ])
      expect((await request('POST', paired, body)).status).toBe(400);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('passes on only the status and reason the desktop gives', async () => {
    const paired = await pair();
    send.mockResolvedValueOnce({
      status: 'waiting',
      reason: 'Project chat is working.',
      secret: 'not for phones',
    } as RemoteProjectChatSendResult);
    expect((await request('POST', paired, { projectId: 'p1', text: 'Hi' })).json).toEqual({
      status: 'waiting',
      reason: 'Project chat is working.',
    });

    send.mockRejectedValueOnce(new Error('Project not found'));
    const failed = await request('POST', paired, { projectId: 'gone', text: 'Hi' });
    expect(failed.status).toBe(500);
    expect(failed.json).toEqual({ error: 'Error: Project not found' });
  });
});
