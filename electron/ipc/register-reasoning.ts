import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import {
  appendReasoningUpdate,
  prepareReasoningFeed,
  readReasoningFeed,
  removeReasoningFeeds,
} from './reasoning.js';
import { assertOptionalString, assertString } from './validate.js';
import type { IpcArgs } from './ipc-args.js';

/** Task-scoped reasoning reports. */
export function registerReasoningHandlers(): void {
  const reasoningArgs = (args: IpcArgs): [string, string, string] => {
    assertString(args.worktreePath, 'worktreePath');
    assertString(args.taskId, 'taskId');
    assertString(args.agentId, 'agentId');
    return [args.worktreePath, args.taskId, args.agentId];
  };
  ipcMain.handle(IPC.ReadReasoningFeed, (_e, args) => {
    const [worktreePath, taskId, agentId] = reasoningArgs(args);
    assertOptionalString(args.knownStamp, 'knownStamp');
    return readReasoningFeed({ worktreePath, taskId, agentId }, args.knownStamp);
  });
  ipcMain.handle(IPC.RemoveReasoningFeeds, (_e, args) => {
    assertString(args.worktreePath, 'worktreePath');
    assertString(args.taskId, 'taskId');
    removeReasoningFeeds(args.worktreePath, args.taskId);
  });
  ipcMain.handle(IPC.PrepareReasoningFeed, (_e, args) => {
    return prepareReasoningFeed(...reasoningArgs(args));
  });
  ipcMain.handle(IPC.AppendReasoningUpdate, (_e, args) => {
    return appendReasoningUpdate(...reasoningArgs(args), args.update);
  });
  ipcMain.handle(IPC.CommitReasoningEdit, (_e, args) => {
    return appendReasoningUpdate(...reasoningArgs(args), args.update, 'user');
  });
}
