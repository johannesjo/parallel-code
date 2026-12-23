/** Commands that hand a Claude Code task to claude.ai: Remote Control and cloud sessions. */

const MAX_SESSION_NAME = 80;

/** Whether an agent command runs the Claude Code CLI. */
export function isClaudeCommand(command: string): boolean {
  return command.split(/[/\\]/).pop() === 'claude';
}

/**
 * The slash command that turns on Remote Control. The first run names the
 * session after the task so it is recognisable on claude.ai; a later run
 * without a name opens the CLI's status panel, which can also disconnect.
 */
export function remoteControlCommand(taskName: string, connect: boolean): string {
  // The command is typed into the TUI, so a newline would submit it early.
  const name = taskName.replace(/\s+/g, ' ').trim().slice(0, MAX_SESSION_NAME);
  return connect && name ? `/remote-control ${name}` : '/remote-control';
}

/**
 * Arguments for `claude --cloud`; passed as argv, never through a shell, so no quoting.
 * One `--cloud=` argument: as a separate argument, a prompt starting with `-` is read as a flag.
 */
export function cloudLaunchArgs(prompt: string): string[] {
  return [`--cloud=${prompt.trim()}`];
}

/**
 * The commit that carries uncommitted work to the cloud. Conventional, so repositories
 * whose hooks enforce the format accept it.
 */
export const CLOUD_HANDOFF_COMMIT_MESSAGE = 'chore: work in progress for cloud handoff';

/** Uncommitted changes, with a few paths to name in a dialog. */
export interface UncommittedSummary {
  count: number;
  /** New files, untracked or staged: a commit would add them, and a push publish them. */
  untracked: number;
  paths: string[];
}

export const NAMED_UNCOMMITTED_PATHS = 5;

export function summarizeUncommitted(
  files: readonly { path: string; status: string }[],
): UncommittedSummary {
  return {
    count: files.length,
    untracked: files.filter((f) => f.status === '?' || f.status === 'A').length,
    paths: files.slice(0, NAMED_UNCOMMITTED_PATHS).map((f) => f.path),
  };
}

/**
 * "3 uncommitted changed files (a.ts, b.ts, …), 1 of them new": what a WIP commit would
 * take along. New files are called out because the push publishes them too.
 */
export function uncommittedLabel(changes: {
  count: number;
  untracked?: number;
  paths: readonly string[];
}): string {
  const noun = changes.count === 1 ? 'changed file' : 'changed files';
  const more = changes.count > changes.paths.length ? ', …' : '';
  const untracked = changes.untracked ?? 0;
  const fresh =
    untracked === 0
      ? ''
      : untracked === changes.count
        ? changes.count === 1
          ? ', a new file'
          : ', all new'
        : `, ${untracked} of them new`;
  return `${changes.count} uncommitted ${noun} (${changes.paths.join(', ')}${more})${fresh}`;
}

/** What the cloud session cannot read from the repository: the task's own state. */
export interface CloudHandoffInput {
  taskName: string;
  /** The prompt the task started from. */
  goal?: string;
  /** The most recent prompts sent to the agent, oldest first. */
  recentPrompts?: readonly string[];
  baseBranch?: string;
  /** Subjects of the commits on the branch, newest first. */
  commitSubjects?: readonly string[];
  /** Changed files with their line counts, committed or not. */
  files?: readonly { path: string; added: number; removed: number }[];
  /** Whether the changes in the worktree are committed, so the cloud clone has them. */
  uncommitted?: boolean;
}

const MAX_PROMPT_CHARS = 6000;
const MAX_SECTION_CHARS = 1500;
const MAX_LISTED_FILES = 20;
const MAX_LISTED_COMMITS = 8;
const MAX_RECENT_PROMPTS = 2;

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max).trimEnd()}…` : trimmed;
}

/**
 * The prompt for a cloud handoff. The cloud session starts without this
 * conversation but clones the repository, so it already has the project's
 * guidance files; this carries only the task: its goal, what was asked since,
 * and the state of the branch. Not terminal output or the full prompt history,
 * which record every answer typed in and can hold secrets.
 */
export function buildCloudHandoffPrompt(input: CloudHandoffInput): string {
  const sections: string[] = [`Continue this task: ${input.taskName.trim()}`];

  const goal = input.goal?.trim();
  if (goal) sections.push(`## Goal\n${clip(goal, MAX_SECTION_CHARS)}`);

  const recent = (input.recentPrompts ?? [])
    .map((p) => p.trim())
    .filter((p) => p && p !== goal)
    .slice(-MAX_RECENT_PROMPTS);
  if (recent.length)
    sections.push(
      `## Latest instructions given to the previous agent\n${recent
        .map((p) => `- ${clip(p, MAX_SECTION_CHARS / 2).replace(/\n+/g, ' ')}`)
        .join('\n')}`,
    );

  const state: string[] = [];
  const base = input.baseBranch ? ` (base: ${input.baseBranch})` : '';
  const commits = (input.commitSubjects ?? []).slice(0, MAX_LISTED_COMMITS);
  if (commits.length)
    state.push(`Commits on the branch${base}:\n${commits.map((c) => `- ${c}`).join('\n')}`);
  const files = input.files ?? [];
  if (files.length) {
    const listed = files
      .slice(0, MAX_LISTED_FILES)
      .map((f) => `- ${f.path} (+${f.added} -${f.removed})`);
    if (files.length > MAX_LISTED_FILES)
      listed.push(`- … and ${files.length - MAX_LISTED_FILES} more`);
    state.push(`Files changed so far:\n${listed.join('\n')}`);
  }
  if (input.uncommitted)
    state.push(
      'Some local changes were not committed and are not on the branch, so the work may be incomplete.',
    );
  if (state.length) sections.push(`## State of the branch\n${state.join('\n\n')}`);
  else sections.push('The branch has the work so far.');

  const prompt = sections.join('\n\n');
  return prompt.length > MAX_PROMPT_CHARS ? clip(prompt, MAX_PROMPT_CHARS) : prompt;
}
