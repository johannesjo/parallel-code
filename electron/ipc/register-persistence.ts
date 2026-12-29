import { ipcMain } from 'electron';
import fs from 'fs';
import { IPC } from './channels.js';
import { getUserDataDir } from '../user-data-dir.js';
import { setKeepCommitTimes } from './commit-times.js';
import { settleWorktreeIntents } from './worktree-intents.js';
import type { McpRuntime } from './mcp-runtime.js';
import {
  deleteCustomThemeFile,
  loadAppState,
  loadCustomThemeFiles,
  saveAppState,
  saveCustomThemeFile,
} from './persistence.js';
import { loadKeybindings, saveKeybindings } from './keybindings.js';
import { assertString, expandHome, validatePath } from './validate.js';

/** Saved app state, themes and keybindings. */
export function registerPersistenceHandlers(mcp: McpRuntime, taskNames: Map<string, string>): void {
  const { delegation } = mcp;
  // The phone server shares this map with task creation and status updates.
  function syncTaskNamesFromJson(json: string): void {
    try {
      const state = JSON.parse(json) as {
        tasks?: Record<string, { id: string; name: string }>;
        coordinatorNotificationDelayMs?: unknown;
        maxIndependentTasksPerCreator?: unknown;
        keepCommitTimes?: unknown;
      };
      if (state.tasks) {
        // Every snapshot includes collapsed tasks too. Forget names of tasks that closed.
        taskNames.clear();
        for (const t of Object.values(state.tasks)) {
          if (t.id && t.name) taskNames.set(t.id, t.name);
        }
      }
      const delay = state.coordinatorNotificationDelayMs;
      if (typeof delay === 'number' && Number.isFinite(delay)) {
        mcp.coordinator()?.setNotificationDelayMs(delay);
      }
      const independentLimit = state.maxIndependentTasksPerCreator;
      delegation.setMaxIndependentPerCreator(
        typeof independentLimit === 'number' ? independentLimit : Number.NaN,
      );
      setKeepCommitTimes(state.keepCommitTimes === true);
    } catch (e) {
      console.warn('Ignoring malformed saved state:', e);
    }
  }
  ipcMain.handle(IPC.SaveAppState, (_e, args) => {
    assertString(args.json, 'json');
    const json = delegation.normalizeState(args.json);
    syncTaskNamesFromJson(json);
    saveAppState(json);
    settleWorktreeIntents(json);
  });
  ipcMain.handle(IPC.LoadAppState, () => {
    const json = loadAppState();
    if (json) syncTaskNamesFromJson(json);
    return json;
  });
  ipcMain.handle(IPC.LoadCustomThemes, () => loadCustomThemeFiles());
  ipcMain.handle(IPC.SaveCustomTheme, (_e, args) => {
    assertString(args.id, 'id');
    assertString(args.css, 'css');
    if (!/^[a-zA-Z0-9_-]+$/.test(args.id)) throw new Error('Invalid theme id');
    saveCustomThemeFile(args.id, args.css);
  });
  ipcMain.handle(IPC.DeleteCustomTheme, (_e, args) => {
    assertString(args.id, 'id');
    if (!/^[a-zA-Z0-9_-]+$/.test(args.id)) throw new Error('Invalid theme id');
    deleteCustomThemeFile(args.id);
  });

  // --- Keybindings ---
  ipcMain.handle(IPC.LoadKeybindings, () => {
    return loadKeybindings(getUserDataDir());
  });

  ipcMain.handle(IPC.SaveKeybindings, (_e, args) => {
    assertString(args?.json, 'json');
    saveKeybindings(getUserDataDir(), args.json);
  });

  ipcMain.handle(IPC.CheckPathExists, (_e, args) => {
    assertString(args.path, 'path');
    // Terminal links check ~/ paths too.
    const filePath = expandHome(args.path);
    validatePath(filePath, 'path');
    return fs.existsSync(filePath);
  });
}
