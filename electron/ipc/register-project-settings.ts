import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import { projectAgentEnv, setProjectAgentEnv } from './project-env.js';
import { setProjectWorktreeSettings } from './project-worktree.js';
import {
  buildWorktreeScriptEnv,
  describeWorktreeScriptFailure,
  runWorktreeScript,
  validateWorktreeScript,
} from './worktree-scripts.js';
import { assertOptionalString, assertString } from './validate.js';
import { branchNameArg, projectRootArg, worktreePathArg } from './ipc-args.js';

/** A project’s agent environment, worktree settings and suspend or resume scripts. */
export function registerProjectSettingsHandlers(): void {
  ipcMain.handle(IPC.SetProjectAgentEnv, (_e, args) => {
    assertString(args.projectId, 'projectId');
    setProjectAgentEnv(args.projectId, args.env);
  });

  ipcMain.handle(IPC.SetProjectWorktreeSettings, (_e, args) => {
    assertString(args.projectId, 'projectId');
    setProjectWorktreeSettings(args.projectId, args);
  });

  // A project's suspend or resume script, run headless in the worktree of a
  // task being minimized or restored. The renderer does not wait on it to
  // change the layout; a failure comes back as a warning to show.
  ipcMain.handle(IPC.RunWorktreeLifecycleScript, async (_e, args) => {
    if (args.kind !== 'suspend' && args.kind !== 'resume')
      throw new Error('kind must be "suspend" or "resume"');
    const projectRoot = projectRootArg(args);
    const worktreePath = worktreePathArg(args);
    const branchName = args.branchName ? branchNameArg(args) : undefined;
    assertOptionalString(args.projectId, 'projectId');
    assertOptionalString(args.taskId, 'taskId');
    validateWorktreeScript(args.script, 'script');
    const result = await runWorktreeScript({
      worktreePath,
      projectRoot,
      script: args.script,
      taskId: args.taskId,
      env: {
        ...projectAgentEnv(args.projectId),
        ...buildWorktreeScriptEnv({ projectRoot, worktreePath, branchName }),
      },
    });
    const warning = describeWorktreeScriptFailure(
      args.kind === 'suspend' ? 'Suspend' : 'Resume',
      result,
    );
    return warning ? { warning } : {};
  });
}
