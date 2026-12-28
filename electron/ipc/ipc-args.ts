import type { ShownWork } from './shared-types.js';
import path from 'path';
import { assertString, assertStringArray, validatePath } from './validate.js';
import { validateBranchName } from '../mcp/validation.js';

/** Argument checks shared by the `register-*` handler modules. */

/** Reject relative paths that attempt directory traversal or are absolute. */
export function validateRelativePath(p: unknown, label: string): void {
  if (typeof p !== 'string') throw new Error(`${label} must be a string`);
  if (path.isAbsolute(p)) throw new Error(`${label} must not be absolute`);
  if (p.includes('..')) throw new Error(`${label} must not contain ".."`);
}

export type IpcArgs = Record<string, unknown>;

export function absolutePathArg(args: IpcArgs, key: string): string {
  const value = args[key];
  validatePath(value, key);
  return value as string;
}

export function projectRootArg(args: IpcArgs): string {
  return absolutePathArg(args, 'projectRoot');
}

export function worktreePathArg(args: IpcArgs): string {
  return absolutePathArg(args, 'worktreePath');
}

export function branchNameArg(args: IpcArgs): string {
  return validateBranchName(args.branchName, 'branchName');
}

export function optionalBaseBranch(args: IpcArgs): string | undefined {
  const baseBranch = args.baseBranch || undefined;
  return baseBranch ? validateBranchName(baseBranch, 'baseBranch') : undefined;
}

export function optionalWorktreePath(args: IpcArgs): string | undefined {
  const worktreePath = args.worktreePath || undefined;
  if (worktreePath) validatePath(worktreePath, 'worktreePath');
  return worktreePath as string | undefined;
}

/** A complete commit id: an abbreviated one could name another commit later. */
export function fullCommitArg(args: IpcArgs, label: string): string {
  const hash = args[label];
  assertString(hash, label);
  if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new Error(`Invalid ${label}`);
  return hash;
}

/** What the user was told goes with a merged task's worktree. */
export function optionalShownWork({ shown }: IpcArgs): ShownWork | undefined {
  if (shown === undefined) return undefined;
  const { files, repositories }: Record<keyof ShownWork, unknown> = Object(shown);
  assertStringArray(files, 'shown.files');
  assertStringArray(repositories, 'shown.repositories');
  return { files, repositories };
}
