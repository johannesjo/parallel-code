// REST helpers for the mobile SPA. Data flows over the WebSocket (see ws.ts);
// these cover the request/response actions: pairing, task creation, and
// reading/saving task notes.

import type {
  RemoteCloudHandoff,
  RemoteMergeResult,
  RemoteProjectChatSendResult,
  RemoteTaskImage,
  RemoteTaskNotes,
} from '../../electron/remote/protocol';
import { getToken, getPairedToken } from './auth';

export class ApiError extends Error {
  status: number;
  /** Parsed JSON error body, kept for routes that answer with more than a message. */
  body: unknown;
  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request<T>(
  path: string,
  opts: { method?: string; body?: unknown; token: string },
): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${opts.token}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  }).catch(() => {
    // Without an answer the browser only says "Failed to fetch".
    throw new ApiError('Cannot reach your computer', 0);
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let body: unknown;
    try {
      body = await res.json();
      const error = (body as { error?: unknown } | null)?.error;
      if (typeof error === 'string' && error) msg = error;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(msg, res.status, body);
  }
  return res.json() as Promise<T>;
}

/** Submit the desktop PIN; returns the elevated paired token on success. */
export async function verifyPairingPin(pin: string, remember: boolean): Promise<string> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  const r = await request<{ token: string }>('/api/pair/verify', {
    method: 'POST',
    body: { pin, remember },
    token,
  });
  return r.token;
}

export interface MobileProject {
  id: string;
  name: string;
  color?: string;
  icon?: string;
  /** The project the desktop last created a task in. */
  lastUsed?: boolean;
  agentName?: string;
  /** Reasoning levels the project's agent takes; missing from older desktops. */
  efforts?: string[];
  /** The level the agent's own arguments set, which "Default" keeps. */
  configuredEffort?: string;
}

/** List projects the New task screen can target. Requires a paired token. */
export function fetchProjects(): Promise<MobileProject[]> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  return request<MobileProject[]>('/api/mobile/projects', { token });
}

/** Create a top-level task. Requires a paired token. Returns the new task id. */
export async function createTask(input: {
  projectId: string;
  name: string;
  prompt: string;
  /** Omitted for "Default": the agent keeps its configured level. */
  effort?: string;
}): Promise<string> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  const r = await request<{ taskId: string }>('/api/mobile/tasks', {
    method: 'POST',
    body: input,
    token,
  });
  return r.taskId;
}

/**
 * Hand a message to a project's Project chat, which the desktop sends when
 * Project chat can take it. Requires a paired token.
 */
export function sendProjectChatMessage(
  projectId: string,
  text: string,
): Promise<RemoteProjectChatSendResult> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  return request<RemoteProjectChatSendResult>('/api/mobile/project-chat', {
    method: 'POST',
    body: { projectId, text },
    token,
  });
}

/** Fetch the notes for a task. Works with the base connection token. */
export async function fetchNotes(taskId: string): Promise<RemoteTaskNotes> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  return request<RemoteTaskNotes>(`/api/mobile/notes/${encodeURIComponent(taskId)}`, { token });
}

export interface TaskDiff {
  diff: string;
  /** True when the diff was cut short for the phone. */
  truncated: boolean;
  /** True when the task has no branch of its own, so there is nothing to review. */
  unsupported?: boolean;
}

/** Fetch a task's diff for review. Works with the base connection token. */
export function fetchTaskDiff(taskId: string): Promise<TaskDiff> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  return request<TaskDiff>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/diff`, { token });
}

/** An image in the task folder as a data URL. Works with the base connection token. */
export async function fetchTaskImage(taskId: string, path: string): Promise<string> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  const query = new URLSearchParams({ path });
  const { dataUrl } = await request<{ dataUrl: string }>(
    `/api/mobile/tasks/${encodeURIComponent(taskId)}/image?${query}`,
    { token },
  );
  return dataUrl;
}

/** The newest images in the task folder. Works with the base connection token. */
export async function fetchTaskImages(taskId: string): Promise<RemoteTaskImage[]> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  const { images } = await request<{ images: RemoteTaskImage[] }>(
    `/api/mobile/tasks/${encodeURIComponent(taskId)}/images`,
    { token },
  );
  return images;
}

export interface ReadinessCheck {
  label: string;
  status: 'pass' | 'warning' | 'blocked' | 'checking' | 'neutral';
  detail: string;
}

export interface MergeReadiness {
  readiness: {
    overall: 'ready' | 'attention' | 'blocked' | 'checking';
    checks: ReadinessCheck[];
  };
  canMerge: boolean;
  /** Uncommitted changes where the merge lands; absent without any, and from older desktops. */
  targetChanges?: 'set-aside' | 'blocked';
  baseBranch: string;
  branchName: string;
  /** Whether closing also deletes the branch; absent from older desktops. */
  deleteBranchOnClose?: boolean;
}

/** Fetch read-only merge readiness. Works with the base connection token. */
export function fetchMergeReadiness(taskId: string): Promise<MergeReadiness> {
  const token = getToken();
  if (!token) throw new ApiError('Not connected', 401);
  return request<MergeReadiness>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/readiness`, {
    token,
  });
}

/**
 * Merge a task. Requires a paired token: this runs real git. `kept` in the answer
 * says why the merged task is still open although `cleanup` was asked for.
 */
export function mergeTask(
  taskId: string,
  opts: { squash: boolean; cleanup: boolean; setAside: boolean },
): Promise<RemoteMergeResult> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  return request<RemoteMergeResult>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/merge`, {
    method: 'POST',
    body: opts,
    token,
  });
}

/**
 * Close a task. Requires a paired token: this removes its worktree.
 *
 * The desktop refuses when closing would lose work and answers 409 with
 * warnings, so the caller must decide whether to retry with `force`.
 * Returns those warnings; an empty array means the task was closed.
 */
export async function closeTask(taskId: string, force = false): Promise<{ warnings: string[] }> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  try {
    await request<{ ok: boolean }>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/close`, {
      method: 'POST',
      body: { force },
      token,
    });
    return { warnings: [] };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) return { warnings: closeWarnings(err) };
    throw err;
  }
}

/** The desktop's own list of what closing would lose; the message alone names none of it. */
function closeWarnings(err: ApiError): string[] {
  const warnings = (err.body as { warnings?: unknown } | null | undefined)?.warnings;
  const listed = Array.isArray(warnings)
    ? warnings.filter((w): w is string => typeof w === 'string' && w.length > 0)
    : [];
  return listed.length > 0 ? listed : [err.message];
}

export type SaveNotesResult =
  | { saved: true; version: string }
  | { saved: false; desktop: RemoteTaskNotes };

/**
 * Save the notes for a task. Requires a paired token (it is a write). `base` is the version
 * the user edited: once the desktop has another one, nothing is saved and that one comes back.
 */
export async function saveNotes(
  taskId: string,
  notes: string,
  base: string | undefined,
): Promise<SaveNotesResult> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  try {
    const { version } = await request<{ version: string }>(
      `/api/mobile/notes/${encodeURIComponent(taskId)}`,
      { method: 'PUT', body: { notes, base }, token },
    );
    return { saved: true, version };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409)
      return { saved: false, desktop: err.body as RemoteTaskNotes };
    throw err;
  }
}

/** Notification delivery is owned by this paired phone, independently of its live socket. */
export function fetchPushSettings(): Promise<{ publicKey: string; endpoint: string | null }> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Authorize this phone first', 401);
  return request('/api/mobile/push', { token });
}

export function savePushSubscription(subscription: PushSubscriptionJSON): Promise<{ ok: true }> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Authorize this phone first', 401);
  return request('/api/mobile/push', { token, method: 'PUT', body: subscription });
}

export function removePushSubscription(endpoint: string): Promise<{ ok: true }> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Authorize this phone first', 401);
  return request('/api/mobile/push', { token, method: 'DELETE', body: { endpoint } });
}

/** The desktop's Fix CI prompt for the task's PR; null when no check failed. Paired only. */
export async function fetchFixCiPrompt(taskId: string): Promise<string | null> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  const r = await request<{ prompt: string | null }>(
    `/api/mobile/tasks/${encodeURIComponent(taskId)}/fix-ci`,
    { token },
  );
  return r.prompt;
}

/** Send the reviewed Fix CI prompt to the task's agent. Paired only. */
export async function sendFixCiPrompt(taskId: string, prompt: string): Promise<void> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  await request<{ ok: boolean }>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/fix-ci`, {
    method: 'POST',
    body: { prompt },
    token,
  });
}

/** Whether the task can continue in a claude.ai cloud session, with its default prompt. Paired only. */
export function fetchCloudHandoff(taskId: string): Promise<RemoteCloudHandoff> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  return request(`/api/mobile/tasks/${encodeURIComponent(taskId)}/cloud`, { token });
}

/** Push the branch when asked, then start the cloud session on the desktop. Paired only. */
export async function startCloudHandoff(
  taskId: string,
  options: { prompt: string; push: boolean; commit: boolean },
): Promise<void> {
  const token = getPairedToken();
  if (!token) throw new ApiError('Not paired', 401);
  await request<{ ok: boolean }>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/cloud`, {
    method: 'POST',
    body: options,
    token,
  });
}
