/**
 * Every IPC handler the document workspace owns, in one place. Handlers take
 * the project root from the renderer and validate it; document paths are
 * repo-relative and checked against traversal.
 */
import { ipcMain, type BrowserWindow } from 'electron';
import { IPC } from '../ipc/channels.js';
import {
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  expandHome,
  validatePath,
} from '../ipc/validate.js';
import {
  acceptDocumentCandidate,
  cancelDocumentRun,
  commitDocumentEdits,
  discardDocumentEdits,
  dispatchDocumentRun,
  getDocumentAtCommit,
  getDocumentDiff,
  getDocumentHistory,
  getDocumentCommitFiles,
  listDocumentRuns,
  readDocumentSnapshot,
  rejectDocumentRun,
  revertDocumentCommit,
  setDocumentCandidateNote,
  startDocumentWatcher,
  stopAllDocumentRuns,
  stopAllDocumentWatchers,
  stopDocumentWatcher,
  validateDocumentPath,
  validateSha,
  writeDocumentBlock,
} from './runs.js';
import { inspectDocumentFolder, prepareDocumentProject } from './setup.js';
import {
  convertQuickEdit,
  onQuickEditWarning,
  openQuickEdit,
  stopAllQuickEditSyncs,
  stopQuickEditSync,
  syncQuickEditForAgent,
} from './quick-edit.js';
import { discardUnusedQuickEdit } from './quick-edit-discard.js';
import { getUserDataDir } from '../user-data-dir.js';
import { listProjectFiles } from './files.js';
import { readCandidateLog } from './logs.js';
import {
  askAnnotation,
  deleteAnnotation,
  readAnnotations,
  saveAnnotation,
  stopAllAsks,
} from './annotations.js';
import { readTourNotes, saveTourNotes } from './tour-notes.js';
import { documentCodeFolder } from './code-folder.js';

type IpcArgs = Record<string, unknown>;

function projectRootArg(args: IpcArgs): string {
  validatePath(args.projectRoot, 'projectRoot');
  return args.projectRoot as string;
}

export function registerDocumentHandlers(win: BrowserWindow): void {
  onQuickEditWarning((warning) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.QuickEditWarning, warning);
  });
  ipcMain.handle(IPC.ReadDocument, (_e, args) => {
    return readDocumentSnapshot(projectRootArg(args), validateDocumentPath(args.documentPath));
  });
  ipcMain.handle(IPC.WriteDocumentBlock, (_e, args) => {
    return writeDocumentBlock(projectRootArg(args), args);
  });

  ipcMain.handle(IPC.StartDocumentWatcher, (_e, args) => {
    assertString(args.key, 'key');
    const projectRoot = projectRootArg(args);
    startDocumentWatcher(win, args.key, projectRoot, validateDocumentPath(args.documentPath));
  });

  ipcMain.handle(IPC.StopDocumentWatcher, (_e, args) => {
    assertString(args.key, 'key');
    stopDocumentWatcher(args.key);
  });

  ipcMain.handle(IPC.InspectDocumentFolder, (_e, args) => {
    return inspectDocumentFolder(projectRootArg(args));
  });

  ipcMain.handle(IPC.PrepareDocumentProject, (_e, args) => {
    return prepareDocumentProject(
      projectRootArg(args),
      args.documentPath,
      typeof args.title === 'string' ? args.title : undefined,
    );
  });

  ipcMain.handle(IPC.OpenQuickEdit, (_e, args) => {
    assertString(args.sourcePath, 'sourcePath');
    const sourcePath = expandHome(args.sourcePath);
    validatePath(sourcePath, 'sourcePath');
    assertOptionalBoolean(args.create, 'create');
    return openQuickEdit(getUserDataDir(), sourcePath, args.create === true);
  });

  ipcMain.handle(IPC.ConvertQuickEdit, (_e, args) => {
    validatePath(args.folder, 'folder');
    return convertQuickEdit(
      getUserDataDir(),
      projectRootArg(args),
      validateDocumentPath(args.documentPath),
      args.folder as string,
    );
  });

  // Only a lookup among running syncs, so any root the renderer names is harmless.
  ipcMain.handle(IPC.StopQuickEdit, (_e, args) => stopQuickEditSync(projectRootArg(args)));

  ipcMain.handle(IPC.SyncQuickEditForAgent, (_e, args) => {
    assertString(args.sourcePath, 'sourcePath');
    return syncQuickEditForAgent(projectRootArg(args), args.sourcePath);
  });

  // Deletes only inside the app's quick-edit folder; anything else is refused.
  ipcMain.handle(IPC.DiscardUnusedQuickEdit, (_e, args) =>
    discardUnusedQuickEdit(getUserDataDir(), projectRootArg(args)),
  );

  ipcMain.handle(IPC.ListDocumentRuns, (_e, args) => {
    return listDocumentRuns(projectRootArg(args));
  });

  ipcMain.handle(IPC.ListDocumentFiles, (_e, args) => {
    return listProjectFiles(projectRootArg(args));
  });

  ipcMain.handle(IPC.ReadDocumentCandidateLog, (_e, args) => {
    return readCandidateLog(projectRootArg(args), args.runId, args.candidateId);
  });

  ipcMain.handle(IPC.DispatchDocumentRun, (_e, args) => {
    return dispatchDocumentRun(win, {
      projectRoot: projectRootArg(args),
      documentPath: args.documentPath,
      instruction: args.instruction,
      scope: args.scope,
      candidates: args.candidates,
      refinement: args.refinement,
      merge: args.merge,
    });
  });

  ipcMain.handle(IPC.CancelDocumentRun, (_e, args) => {
    cancelDocumentRun(args.runId);
  });

  ipcMain.handle(IPC.AcceptDocumentCandidate, (_e, args) => {
    return acceptDocumentCandidate(
      projectRootArg(args),
      args.runId,
      args.candidateId,
      args.partial,
    );
  });

  ipcMain.handle(IPC.RejectDocumentRun, (_e, args) => {
    return rejectDocumentRun(projectRootArg(args), args.runId);
  });

  ipcMain.handle(IPC.SetDocumentCandidateNote, (_e, args) => {
    return setDocumentCandidateNote(projectRootArg(args), args.runId, args.candidateId, args.note);
  });

  ipcMain.handle(IPC.GetDocumentHistory, (_e, args) => {
    const projectRoot = projectRootArg(args);
    assertOptionalBoolean(args.wholeProject, 'wholeProject');
    return getDocumentHistory(
      projectRoot,
      validateDocumentPath(args.documentPath),
      args.wholeProject === true,
    );
  });

  ipcMain.handle(IPC.GetDocumentAtCommit, (_e, args) => {
    return getDocumentAtCommit(
      projectRootArg(args),
      validateSha(args.sha),
      validateDocumentPath(args.documentPath),
    );
  });

  ipcMain.handle(IPC.GetDocumentDiff, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const to = validateSha(args.to, 'to');
    // `from` is a commit hash, or that hash's parent for history entries.
    assertString(args.from, 'from');
    const from = args.from.endsWith('^')
      ? `${validateSha(args.from.slice(0, -1), 'from')}^`
      : validateSha(args.from, 'from');
    return getDocumentDiff(projectRoot, from, to, validateDocumentPath(args.documentPath));
  });

  ipcMain.handle(IPC.GetDocumentCommitFiles, (_e, args) => {
    return getDocumentCommitFiles(projectRootArg(args), validateSha(args.sha));
  });

  ipcMain.handle(IPC.RevertDocumentCommit, (_e, args) => {
    return revertDocumentCommit(projectRootArg(args), validateSha(args.sha));
  });

  ipcMain.handle(IPC.CommitDocumentEdits, (_e, args) => {
    return commitDocumentEdits(projectRootArg(args));
  });

  ipcMain.handle(IPC.DiscardDocumentEdits, (_e, args) => {
    return discardDocumentEdits(projectRootArg(args));
  });

  // --- Annotations ---
  ipcMain.handle(IPC.ListDocumentAnnotations, (_e, args) => {
    return readAnnotations(projectRootArg(args));
  });

  ipcMain.handle(IPC.SaveDocumentAnnotation, (_e, args) => {
    return saveAnnotation(projectRootArg(args), args.annotation);
  });

  ipcMain.handle(IPC.DeleteDocumentAnnotation, (_e, args) => {
    if (args.sent !== undefined) {
      assertString(args.sent?.updatedAt, 'sent.updatedAt');
      assertString(args.sent?.text, 'sent.text');
    }
    return deleteAnnotation(projectRootArg(args), args.id, args.sent);
  });

  ipcMain.handle(IPC.AskDocumentAnnotation, (_e, args) => {
    const projectRoot = projectRootArg(args);
    assertOptionalString(args.envFile, 'envFile');
    return askAnnotation(win, {
      projectRoot,
      documentPath: args.documentPath,
      annotationId: args.annotationId,
      agentId: args.agentId,
      agentName: args.agentName,
      command: args.command,
      envFile: args.envFile,
    });
  });

  // --- Tour notes ---
  ipcMain.handle(IPC.LoadDocumentTourNotes, (_e, args) => {
    return readTourNotes(projectRootArg(args), args.documentPath);
  });

  ipcMain.handle(IPC.SaveDocumentTourNotes, (_e, args) => {
    return saveTourNotes(projectRootArg(args), args.documentPath, args.saved);
  });

  ipcMain.handle(IPC.DocumentCodeFolder, (_e, args) => {
    const { quickEditSource } = args;
    if (quickEditSource !== undefined) validatePath(quickEditSource, 'quickEditSource');
    return documentCodeFolder(projectRootArg(args), quickEditSource as string | undefined);
  });
}

/** Everything the feature keeps alive; called on app quit. */
export function stopAllDocumentWork(): void {
  stopAllDocumentWatchers();
  stopAllQuickEditSyncs();
  stopAllDocumentRuns();
  stopAllAsks();
}
