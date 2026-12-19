/**
 * IPC handlers for per-project data that outlives tasks. The renderer names
 * the project; its id is validated before any path is built, and item ids are
 * validated before any filesystem call.
 */
import { ipcMain } from 'electron';
import { IPC } from '../ipc/channels.js';
import { assertStringArray, validatePath } from '../ipc/validate.js';
import { validateBranchName } from '../mcp/validation.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  deleteLibraryItem,
  listLibrary,
  readLibraryItem,
  recordLibrarySnapshot,
} from './library.js';
import { changeMemory, countMemory, parseMemoryChange, readMemory } from './memory.js';
import { memoryBaseHead, memoryView, servedMemory } from './memory-service.js';
import { deleteProjectData, reattachProjectData, validateProjectId } from './storage.js';

type IpcArgs = Record<string, unknown>;

function projectIdArg(args: IpcArgs | undefined): string {
  return validateProjectId(args?.projectId);
}

function memoryContextArg(args: IpcArgs) {
  const projectId = projectIdArg(args);
  validatePath(args.projectPath, 'projectPath');
  return {
    projectId,
    projectPath: args.projectPath as string,
    ...(args.baseBranch !== undefined && {
      baseBranch: validateBranchName(args.baseBranch, 'baseBranch'),
    }),
  };
}

/** `notifyMemoryChanged` tells the renderer a project's memory changed, whoever changed it. */
export function registerProjectDataHandlers(
  notifyMemoryChanged: (projectId: string) => void,
): void {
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
    const [library, memory] = await Promise.all([
      listLibrary(getUserDataDir(), projectId),
      readMemory(getUserDataDir(), projectId),
    ]);
    return { libraryItems: library.length, memoryEntries: countMemory(memory).total };
  });
  ipcMain.handle(IPC.MemoryRead, (_e, args: IpcArgs) =>
    memoryView(getUserDataDir(), memoryContextArg(args)),
  );
  ipcMain.handle(IPC.MemoryServed, async (_e, args: IpcArgs) => {
    const { entries } = await servedMemory(getUserDataDir(), memoryContextArg(args));
    return entries;
  });
  ipcMain.handle(IPC.MemoryChange, async (_e, args: IpcArgs) => {
    const context = memoryContextArg(args);
    const change = parseMemoryChange(args.change);
    // Only what becomes active, or is confirmed, records the base head.
    const commit =
      change.action === 'add' ||
      change.action === 'accept' ||
      change.action === 'restore' ||
      change.action === 'reconfirm'
        ? await memoryBaseHead(context)
        : undefined;
    const entry = await changeMemory(
      getUserDataDir(),
      context.projectId,
      change,
      commit,
      context.projectPath,
    );
    notifyMemoryChanged(context.projectId);
    return entry;
  });
  ipcMain.handle(IPC.ProjectDataReattach, async (_e, args: IpcArgs) => {
    const projectId = projectIdArg(args);
    validatePath(args.projectPath, 'projectPath');
    assertStringArray(args.currentProjectIds, 'currentProjectIds');
    const restored = await reattachProjectData(
      getUserDataDir(),
      projectId,
      args.projectPath as string,
      args.currentProjectIds,
    );
    // The memory came back with the Library; a Memory view already open shows it.
    if (restored) notifyMemoryChanged(projectId);
    return restored;
  });
  ipcMain.handle(IPC.ProjectDataDelete, async (_e, args: IpcArgs) => {
    const projectId = projectIdArg(args);
    await deleteProjectData(getUserDataDir(), projectId);
    notifyMemoryChanged(projectId);
  });
}
