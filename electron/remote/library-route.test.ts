import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MCPClient } from '../mcp/client.js';
import { getAgentMeta } from '../ipc/pty.js';
import { recordLibrarySnapshot } from '../projects/library.js';
import { createAgentLibraryOps } from '../projects/library-agent.js';
import type { LibrarySnapshotInput } from '../shared/library.js';
import { startRemoteServer } from './server.js';

vi.mock('../ipc/git-exclude.js', () => ({ appendGitInfoExcludeBlock: () => 'appended' }));

vi.mock('../ipc/pty.js', () => ({
  writeToAgent: vi.fn(),
  resizeAgent: vi.fn(),
  killAgent: vi.fn(),
  subscribeToAgent: vi.fn(),
  subscribeToAgentRendered: vi.fn(() => null),
  unsubscribeFromAgent: vi.fn(),
  getAgentScrollback: vi.fn(() => null),
  getActiveAgentIds: vi.fn(() => []),
  getAgentCols: vi.fn(() => 80),
  onPtyEvent: vi.fn(() => vi.fn()),
  getAgentMeta: vi.fn(),
}));

let root: string;
let server: Awaited<ReturnType<typeof startRemoteServer>>;
let client: MCPClient;
// What the renderer would answer: each task's project.
const projects: Record<string, { projectId: string; projectPath: string; taskName: string }> = {
  'task-1': { projectId: 'proj-a', projectPath: '/nonexistent/a', taskName: 'Fix auth' },
  'task-2': { projectId: 'proj-b', projectPath: '/nonexistent/b', taskName: 'Other project' },
};
const resolveTask = vi.fn(async (taskId: string) => {
  const project = projects[taskId];
  if (!project) throw new Error('Unknown task');
  return project;
});

function snapshot(overrides: Partial<LibrarySnapshotInput>): LibrarySnapshotInput {
  return {
    taskId: 'old-task',
    name: 'Old task',
    outcome: 'merged',
    closedAt: Date.UTC(2026, 10, 3),
    prompts: ['Do something'],
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), 'library-route-'));
  vi.mocked(getAgentMeta).mockReturnValue({
    taskId: 'task-1',
    agentId: 'agent-1',
    command: 'claude',
    isShell: false,
  });
  const ops = createAgentLibraryOps({ root: () => root, resolveTask });
  server = await startRemoteServer({
    port: 0,
    host: '127.0.0.1',
    staticDir: '/nonexistent',
    getTaskName: (id) => id,
    getAgentStatus: () => ({ status: 'running', exitCode: null, lastLine: '' }),
    getCoordinator: () => null,
    searchLibrary: ops.searchLibrary,
    readLibrary: ops.readLibrary,
  });
  client = new MCPClient(
    `http://127.0.0.1:${server.port}`,
    server.registerCanvasAgent('task-1', 'agent-1'),
  );
});

afterEach(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

interface SearchResult {
  note: string;
  total: number;
  entries: { id: string; name: string; outcome: string; closedAt: string; summary?: string }[];
}

it('finds entries by prompt and by completion summary, newest first', async () => {
  await recordLibrarySnapshot(
    root,
    'proj-a',
    snapshot({ name: 'Retry flaky upload', prompts: ['Add exponential backoff to the uploader'] }),
  );
  await recordLibrarySnapshot(
    root,
    'proj-a',
    snapshot({
      name: 'Speed up sync',
      closedAt: Date.UTC(2026, 10, 20),
      prompts: ['Make it faster'],
      report: { summary: 'Batched the uploader requests; backoff left as is.' },
    }),
  );
  await recordLibrarySnapshot(root, 'proj-a', snapshot({ name: 'Unrelated', prompts: ['Docs'] }));

  const byPrompt = (await client.searchLibrary('task-1', {
    query: 'exponential',
    limit: 10,
  })) as SearchResult;
  expect(byPrompt.entries.map((e) => e.name)).toEqual(['Retry flaky upload']);

  const both = (await client.searchLibrary('task-1', {
    query: 'UPLOADER backoff',
    limit: 10,
  })) as SearchResult;
  expect(both.total).toBe(2);
  expect(both.entries.map((e) => e.name)).toEqual(['Speed up sync', 'Retry flaky upload']);
  expect(both.entries[0]).toMatchObject({
    outcome: 'merged',
    closedAt: '2026-11-20T00:00:00.000Z',
    summary: 'Batched the uploader requests; backoff left as is.',
  });
  expect(both.note).toMatch(/earlier tasks/i);

  const limited = (await client.searchLibrary('task-1', { query: '', limit: 1 })) as SearchResult;
  expect(limited.total).toBe(3);
  expect(limited.entries).toHaveLength(1);
});

it('keeps a task to its own project’s Library, for search and read', async () => {
  const own = await recordLibrarySnapshot(root, 'proj-a', snapshot({ name: 'Own task' }));
  const other = await recordLibrarySnapshot(
    root,
    'proj-b',
    snapshot({ name: 'Secret of another project', prompts: ['Own task too'] }),
  );

  const found = (await client.searchLibrary('task-1', { query: '', limit: 25 })) as SearchResult;
  expect(found.entries.map((e) => e.id)).toEqual([own.id]);

  const read = (await client.readLibrary('task-1', own.id)) as { entry: { name: string } };
  expect(read.entry.name).toBe('Own task');
  // Another project's id reads as not found, never as that project's entry.
  await expect(client.readLibrary('task-1', other.id)).rejects.toThrow(/404.*not found/i);
  // Naming the other project's task in the path is refused before any lookup.
  await expect(client.searchLibrary('task-2', { query: '', limit: 10 })).rejects.toThrow('403');
  await expect(client.readLibrary('task-2', other.id)).rejects.toThrow('403');
});

it('refuses a malformed id or query before asking the renderer or the disk', async () => {
  const endpoint = `http://127.0.0.1:${server.port}/api/library/task-1`;
  const headers = {
    Authorization: `Bearer ${server.registerCanvasAgent('task-1', 'agent-1')}`,
    'Content-Type': 'application/json',
  };
  for (const body of [
    { action: 'read', id: '../../memory' },
    { action: 'read', id: '0b8e7a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b/../x' },
    { action: 'read' },
    { action: 'search', query: 'x'.repeat(201), limit: 10 },
    { action: 'search', query: 'x', limit: 0 },
    { action: 'delete', id: '0b8e7a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b' },
  ]) {
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(response.status).toBe(400);
  }
  expect(resolveTask).not.toHaveBeenCalled();
});

it('refuses phone tokens, mobile and paired, and the app token', async () => {
  const base = `http://127.0.0.1:${server.port}`;
  const { pin } = server.generatePairingPin();
  const pairing = await fetch(`${base}/api/pair/verify`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${server.mobileToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  expect(pairing.status).toBe(201);
  const paired = ((await pairing.json()) as { token: string }).token;
  for (const credential of [server.mobileToken, paired, server.token]) {
    const phone = new MCPClient(base, credential);
    await expect(phone.searchLibrary('task-1', { query: '', limit: 10 })).rejects.toThrow(/40[13]/);
    await expect(
      phone.readLibrary('task-1', '0b8e7a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b'),
    ).rejects.toThrow(/40[13]/);
  }
  expect(resolveTask).not.toHaveBeenCalled();
});

it('refuses the GitHub page agent and a document workspace agent', async () => {
  for (const taskId of ['gh-agent-proj-a', 'doc-agent-proj-a']) {
    vi.mocked(getAgentMeta).mockReturnValue({
      taskId,
      agentId: `${taskId}-agent`,
      command: 'claude',
      isShell: false,
    });
    const agentClient = new MCPClient(
      `http://127.0.0.1:${server.port}`,
      server.registerCanvasAgent(taskId, `${taskId}-agent`),
    );
    await expect(agentClient.searchLibrary(taskId, { query: '', limit: 10 })).rejects.toThrow(
      '403',
    );
  }
  expect(resolveTask).not.toHaveBeenCalled();
});
