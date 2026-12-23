// Core IPC — wraps Electron's ipcRenderer for frontend-backend communication.

import { IPC } from '../../electron/ipc/channels';

declare global {
  interface Window {
    electron: {
      ipcRenderer: {
        invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
        on: (channel: string, listener: (...args: unknown[]) => void) => () => void;
        removeAllListeners: (channel: string) => void;
      };
      setZoomFactor: (factor: number) => void;
      /** Returns the absolute filesystem path for a File from a drop event,
       *  or '' for File objects without a backing path (e.g. browser image). */
      getPathForFile: (file: File) => string;
    };
  }
}

export class Channel<T> {
  private _id = crypto.randomUUID();
  cleanup: (() => void) | null = null;
  onmessage: ((msg: T) => void) | null = null;

  constructor() {
    this.cleanup = window.electron.ipcRenderer.on(`channel:${this._id}`, (msg: unknown) => {
      this.onmessage?.(msg as T);
    });
  }

  get id() {
    return this._id;
  }

  toJSON() {
    return { __CHANNEL_ID__: this._id };
  }

  dispose(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.onmessage = null;
  }
}

/** Electron puts this before every failure in the main process; it tells the user nothing. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

export async function invoke<T>(cmd: IPC, args?: Record<string, unknown>): Promise<T> {
  // JSON round-trip ensures all args are structured-clone-safe.
  // Triggers Channel.toJSON() to replace Channel instances with
  // plain { __CHANNEL_ID__: id } objects.
  const safeArgs = args ? (JSON.parse(JSON.stringify(args)) as Record<string, unknown>) : undefined;
  try {
    return (await window.electron.ipcRenderer.invoke(cmd, safeArgs)) as T;
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    // Dialogs and notices show the message as it is; the console also prints the cause,
    // which names the channel.
    throw new Error(err.message.replace(REMOTE_ERROR_PREFIX, ''), { cause: err });
  }
}

/**
 * Invoke an IPC command without awaiting the result.
 * Logs errors to console and optionally calls onError for user-visible feedback.
 */
export function fireAndForget(
  cmd: IPC,
  args?: Record<string, unknown>,
  onError?: (err: unknown) => void,
): void {
  invoke(cmd, args).catch((err: unknown) => {
    console.error(`[IPC] ${cmd} failed:`, err);
    onError?.(err);
  });
}
