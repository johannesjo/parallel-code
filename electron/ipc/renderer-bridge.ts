import { type BrowserWindow, ipcMain } from 'electron';
import crypto from 'crypto';
import { IPC } from './channels.js';

export type CallRenderer = <T>(
  channel: IPC,
  payload: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<T>;

/** Asks the renderer, which owns tasks and their state, and waits for its reply. */
export function createRendererBridge(win: BrowserWindow): CallRenderer {
  // The remote HTTP server runs in main, but task orchestration (worktree +
  // agent spawn + prompt) lives in the renderer. So a paired phone's request
  // round-trips: main → webContents.send → renderer runs its normal createTask
  // → renderer replies via Remote_RendererReply. Reusing the renderer path means
  // mobile-created tasks also appear on the desktop as first-class tasks.
  const pendingRemoteRequests = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  function callRenderer<T>(
    channel: IPC,
    payload: Record<string, unknown>,
    timeoutMs = 120_000,
  ): Promise<T> {
    const reqId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      if (win.isDestroyed()) {
        reject(new Error('Desktop app is not available'));
        return;
      }
      // Generous timeout: creating a task builds a git worktree and symlinks
      // gitignored dirs (e.g. node_modules), which can take a while on large
      // repos. Too short a timeout would report failure to the phone after the
      // task was actually created, inviting a duplicate on retry.
      const timer = setTimeout(() => {
        pendingRemoteRequests.delete(reqId);
        reject(new Error('Desktop app did not respond'));
      }, timeoutMs);
      pendingRemoteRequests.set(reqId, { resolve: resolve as (v: unknown) => void, reject, timer });
      win.webContents.send(channel, { reqId, ...payload });
    });
  }

  ipcMain.handle(
    IPC.Remote_RendererReply,
    (_e, args: { reqId: string; ok: boolean; data?: unknown; error?: string }) => {
      const pending = pendingRemoteRequests.get(args.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRemoteRequests.delete(args.reqId);
      if (args.ok) pending.resolve(args.data);
      else pending.reject(new Error(args.error ?? 'Task creation failed'));
    },
  );

  return callRenderer;
}
