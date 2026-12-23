import type { ModelChoice } from '../../electron/shared/ask-code-models';
import { stripPermissionBypassArgs } from '../../electron/shared/skip-permissions';
import type { AgentDef } from '../ipc/types';
import type { GitIsolationMode } from '../store/types';
import { getTaskDiffBaseBranch } from './load-task-diff';
import { isEffortArg, isModelArg } from './agent-args';
import { cleanPasteText } from './paste-text';

const REVIEW_ASK =
  'Report defects with file locations, impact and evidence; list optional suggestions separately. ' +
  "Don't modify files.";

/**
 * The editable text a second opinion starts from. The reviewer shares the
 * worktree, so the text says where the changes are instead of embedding them,
 * and it is sent exactly as the user leaves it.
 */
export function secondOpinionText(input: {
  gitIsolation: GitIsolationMode;
  baseBranch?: string;
  taskPrompt?: string;
  selection?: { agent: string; text: string };
}): string {
  if (input.selection)
    return `Please check this and suggest concrete improvements.\n\nOutput from ${input.selection.agent}:\n${input.selection.text}`;
  // Matches the task diff viewer: everything since the merge-base, plus new files.
  const base = getTaskDiffBaseBranch(input.gitIsolation, input.baseBranch);
  const changes =
    input.gitIsolation === 'none'
      ? 'Review the work in this folder.'
      : base
        ? `Review the changes on this branch since it split from ${base}, including uncommitted and new files (\`git diff $(git merge-base ${base} HEAD)\`, \`git status\`).`
        : 'Review the changes on this branch since it split from the default branch, including uncommitted and new files.';
  const task = input.taskPrompt?.trim();
  return task
    ? `${changes} Check them against the task below. ${REVIEW_ASK}\n\nTask:\n${task}`
    : `${changes} ${REVIEW_ASK}`;
}

/**
 * Strip what a paste must not carry (see cleanPasteText). Peer message markers,
 * which the queue rejects so a body cannot fake one, get a visible dot
 * ("peer·message").
 */
export function cleanHandoffText(text: string): string {
  return cleanPasteText(text).replace(/((?:begin|end)[\s_-]*peer)[\s_-]*(message)/gi, '$1·$2');
}

function effortArgs(command: string | undefined, effort: string): string[] {
  if (command === 'claude') return ['--effort', effort];
  return command === 'codex' ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : [];
}

/** Add Claude's `--chrome` to a launch's extra flags, which persist with the pane like "Resume with flags…". */
export function withBrowserAccess(def: AgentDef, enabled: boolean): AgentDef {
  const extra = def.extra_args ?? [];
  if (!enabled || extra.includes('--chrome')) return def;
  return { ...def, extra_args: [...extra, '--chrome'] };
}

/** The def without a model or reasoning level typed into its pane's "Resume with flags…". */
export function withoutExtraModelArgs(def: AgentDef): AgentDef {
  const extra = def.extra_args;
  if (!extra) return def;
  return {
    ...def,
    extra_args: extra.filter((_, index) => !isModelArg(extra, index) && !isEffortArg(extra, index)),
  };
}

/** Drops the bypass flags of built-in agents and the skip args the def names itself. */
function stripBypass(def: AgentDef, args: string[]): string[] {
  return stripPermissionBypassArgs(def.command, args, def.skip_permissions_args);
}

/** The def without permission bypass flags typed into its pane's "Resume with flags…". */
export function withoutExtraBypassArgs(def: AgentDef): AgentDef {
  if (!def.extra_args) return def;
  // Read after the agent's own args, as on the command line: in `npx gemini-cli -y`
  // the typed `-y` is only recognised as the wrapped agent's once its name came before.
  const extra = stripBypass(def, [...def.args, ...def.extra_args]).slice(
    stripBypass(def, def.args).length,
  );
  return { ...def, extra_args: extra };
}

/** The def without any permission bypass flag, neither the agent's own nor its pane's. */
export function withoutBypassArgs(def: AgentDef): AgentDef {
  return {
    ...withoutExtraBypassArgs(def),
    args: stripBypass(def, def.args),
    // A def restored from an older profile can lack them.
    resume_args: stripBypass(def, def.resume_args ?? []),
  };
}

/** The agent's own model and reasoning level: no flag is added. */
export const DEFAULT_MODEL_CHOICE: ModelChoice = { model: '', effort: '' };

/**
 * Override model and reasoning flags for this reviewer only; retain other
 * launch and resume settings. Only Claude Code and Codex take a reasoning level.
 */
export function reviewerWithModel(def: AgentDef, model: string, effort = ''): AgentDef {
  const command = def.command.split('/').pop();
  const efforts = effort ? effortArgs(command, effort) : [];
  if (!model && efforts.length === 0) return def;
  // Only flags being replaced go; no level keeps one configured on the agent.
  const replace = (args: string[]) => [
    ...args.filter(
      (_, index) =>
        !(model && isModelArg(args, index)) && !(efforts.length && isEffortArg(args, index)),
    ),
    ...(model ? ['--model', model] : []),
    ...efforts,
  ];
  // Normalize bare automatic-resume defaults before adding overrides: otherwise
  // the launcher's exact default check could resume a different pane's session.
  const resume = def.resume_args.join(' ');
  const resumeArgs =
    command === 'codex' && resume === 'resume --last'
      ? ['resume']
      : command === 'claude' && resume === '--continue'
        ? ['--resume']
        : def.resume_args;
  return { ...def, args: replace(def.args), resume_args: replace(resumeArgs) };
}
