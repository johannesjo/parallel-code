import fs from 'node:fs';
import path from 'node:path';
import type { AutoDiscoveredMcpConfigState } from './types.js';
import { ANTIGRAVITY_MCP_CONFIG, writeWorkspaceConfig } from './workspace-config.js';
import type { ParallelCodeMcpConfig } from './agent-args.js';
import { appendGitInfoExcludeBlock, isTrackedByGit } from '../ipc/git-exclude.js';

/**
 * Antigravity has no MCP launch flag; it reads servers from this workspace file.
 * agy 1.4.6's built-in docs allow `mcp_config.json` in a workspace `.agents/` root,
 * but its MCP page names only global and plugin configs. If a release ignores this
 * file, `.agents/plugins/parallel-code/` (with a `plugin.json`) is the documented home.
 */
export { ANTIGRAVITY_MCP_CONFIG };

/** Creates the config's parent directory. A linked `.agents` could put the token in another checkout. */
function ensureAntigravityConfigDir(workspace: string): void {
  const dir = path.join(workspace, '.agents');
  // Not recursive: a workspace that is gone must fail, not be recreated.
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('.agents must not be a symbolic link.');
}

/** The file holds a session token: keep it out of `git status` and so out of agent commits. */
function excludeAntigravityConfig(workspace: string): void {
  const result = appendGitInfoExcludeBlock(
    workspace,
    `/${ANTIGRAVITY_MCP_CONFIG}`,
    `# Parallel Code Antigravity MCP config (contains ephemeral token)\n/${ANTIGRAVITY_MCP_CONFIG}\n`,
  );
  if (result === 'failed') throw new Error(`Could not exclude ${ANTIGRAVITY_MCP_CONFIG} from Git.`);
}

/**
 * Makes `workspace` safe to hold the token file: refuses a tracked file or a linked
 * `.agents`, creates the directory and excludes the file from Git.
 */
export function prepareAntigravityConfigDir(workspace: string): void {
  if (isTrackedByGit(workspace, ANTIGRAVITY_MCP_CONFIG))
    throw new Error(
      `${ANTIGRAVITY_MCP_CONFIG} is tracked by Git; a commit would publish its MCP token.`,
    );
  ensureAntigravityConfigDir(workspace);
  excludeAntigravityConfig(workspace);
}

export function writeAntigravityMcpConfig(
  workspace: string,
  config: ParallelCodeMcpConfig,
  previous?: AutoDiscoveredMcpConfigState,
) {
  const task = { worktreePath: workspace, autoDiscoveredMcpConfig: previous };
  writeWorkspaceConfig(task, config, true);
  return task.autoDiscoveredMcpConfig;
}
