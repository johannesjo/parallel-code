/**
 * Wires the keep-awake setting to Electron: the saved opt-in, agent lifecycle
 * events, phone access, and the renderer's get/set channels.
 */
import path from 'node:path';
import { ipcMain, powerSaveBlocker } from 'electron';
import { onAgentChatsChanged } from '../chat/sessions.js';
import { IPC } from '../ipc/channels.js';
import { getAgentMeta, listRunningAgentIds, onPtyEvent } from '../ipc/pty.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  createKeepAwake,
  readKeepAwakeSetting,
  writeKeepAwakeSetting,
  type KeepAwake,
} from './keep-awake.js';

// Created on registration, not import, so modules that import this one need no real Electron.
let keepAwake: KeepAwake | null = null;
// Remembered so a change reported before registration still counts.
let phoneAccess = false;
const settingFile = () => path.join(getUserDataDir(), 'keep-awake.json');

// Plain shell terminals don't count; chats have no PTY metadata and are agents.
const anyAgentRunning = () => listRunningAgentIds().some((id) => !getAgentMeta(id)?.isShell);

function syncAgents(): void {
  keepAwake?.update({ agentsRunning: anyAgentRunning() });
}

export function registerKeepAwakeHandlers(): void {
  const controller = createKeepAwake(powerSaveBlocker);
  keepAwake = controller;
  controller.update({ enabled: readKeepAwakeSetting(settingFile()), phoneAccess });
  syncAgents();
  onPtyEvent('spawn', syncAgents);
  // The exit event fires before the session is forgotten; count once it is gone.
  onPtyEvent('exit', () => queueMicrotask(syncAgents));
  onAgentChatsChanged(syncAgents);

  ipcMain.handle(IPC.GetKeepAwake, () => controller.enabled());
  ipcMain.handle(IPC.SetKeepAwake, (_event, args: { enabled?: unknown } | undefined) => {
    const enabled = args?.enabled;
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    writeKeepAwakeSetting(settingFile(), enabled);
    controller.update({ enabled });
    return enabled;
  });
}

/** Phone access is the remote server running at the user's request. */
export function setKeepAwakePhoneAccess(enabled: boolean): void {
  phoneAccess = enabled;
  keepAwake?.update({ phoneAccess });
}

/** Release the blocker on quit. */
export function stopKeepAwake(): void {
  keepAwake?.dispose();
}
