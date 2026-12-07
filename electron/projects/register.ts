/**
 * IPC handlers for per-project data that outlives tasks. The renderer names
 * the project; its id is validated before any path is built, and item ids are
 * validated before any filesystem call.
 */
import { ipcMain } from 'electron';
import { IPC } from '../ipc/channels.js';
import { assertStringArray, validatePath } from '../ipc/validate.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  deleteLibraryItem,
  listLibrary,
  readLibraryItem,
  recordLibrarySnapshot,
} from './library.js';
import { deleteProjectData, reattachProjectData, validateProjectId } from './storage.js';

type IpcArgs = Record<string, unknown>;

function projectIdArg(args: IpcArgs | undefined): string {
  return validateProjectId(args?.projectId);
}

export function registerProjectDataHandlers(): void {
  ipcMain.handle(IPC.LibraryRecordSnapshot, (_e, args: IpcArgs) => {
    const projectId = projectIdArg(args);
    validatePath(args.projectPath, 'projectPath');
    return recordLibrarySnapshot(
      getUserDataDir(),
      projectId,
      args.snapshot,
      args.projectPath as string,
    );
  });
  ipcMain.handle(IPC.LibraryList, (_e, args: IpcArgs) =>
    listLibrary(getUserDataDir(), projectIdArg(args)),
  );
  ipcMain.handle(IPC.LibraryRead, (_e, args: IpcArgs) =>
    readLibraryItem(getUserDataDir(), projectIdArg(args), args.itemId),
  );
  ipcMain.handle(IPC.LibraryDelete, (_e, args: IpcArgs) =>
    deleteLibraryItem(getUserDataDir(), projectIdArg(args), args.itemId),
  );
  ipcMain.handle(IPC.ProjectDataCount, async (_e, args: IpcArgs) => {
    const projectId = projectIdArg(args);
    const library = await listLibrary(getUserDataDir(), projectId);
    return { libraryItems: library.length };
  });
  ipcMain.handle(IPC.ProjectDataReattach, (_e, args: IpcArgs) => {
    const projectId = projectIdArg(args);
    validatePath(args.projectPath, 'projectPath');
    assertStringArray(args.currentProjectIds, 'currentProjectIds');
    return reattachProjectData(
      getUserDataDir(),
      projectId,
      args.projectPath as string,
      args.currentProjectIds,
    );
  });
  ipcMain.handle(IPC.ProjectDataDelete, (_e, args: IpcArgs) =>
    deleteProjectData(getUserDataDir(), projectIdArg(args)),
  );
}
