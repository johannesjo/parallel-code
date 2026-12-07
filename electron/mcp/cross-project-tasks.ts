/** A project that takes tasks, as the renderer lists it. */
export interface TaskProject {
  id: string;
  name: string;
  /** The project's root folder, where its own Dockerfile would be. */
  path: string;
}

/** The container a task in another project runs in; null when it runs on the host. */
export type CrossProjectTaskDocker = {
  /** Undefined for the default image. */
  image?: string;
  /** 'target' when the image is the target project's own, 'creator' when the asking task's. */
  imageOf: 'target' | 'creator';
  /** Set when the target has its own Dockerfile but its image is not built. */
  targetImageNotBuilt?: true;
} | null;

/** What the user is asked before an agent creates a task in another project. */
export interface CrossProjectTaskRequest {
  creatorTaskName: string;
  projectName: string;
  targetProjectName: string;
  name: string;
  prompt: string;
  docker: CrossProjectTaskDocker;
}

/**
 * The container of a task an agent creates in another project. Docker or the host stays the
 * creator's choice: an agent in a container never starts work outside one, and one on the
 * host runs where the user chose to run it. In Docker, the task runs in the target's own image, built
 * from its `.parallel-code/Dockerfile`, when that image is built, since it has the target's
 * toolchain; otherwise in the creator's image, because only the user builds images.
 */
export function crossProjectTaskDocker(
  creator: { dockerMode?: boolean; dockerImage?: string },
  targetImage: { image: string; built: boolean } | null,
): CrossProjectTaskDocker {
  if (!creator.dockerMode) return null;
  if (targetImage?.built) return { image: targetImage.image, imageOf: 'target' };
  return {
    ...(creator.dockerImage !== undefined && { image: creator.dockerImage }),
    imageOf: 'creator',
    ...(targetImage && { targetImageNotBuilt: true as const }),
  };
}

/** A prompt the confirmation dialog shows whole, so the user never approves text unseen. */
export const CROSS_PROJECT_PROMPT_MAX_CHARS = 1500;
export const CROSS_PROJECT_PROMPT_MAX_LINES = 30;

/**
 * Characters a native dialog draws as nothing, though the new agent reads them: terminal
 * controls (C0 except tab and line breaks, DEL, C1) and every default-ignorable code point,
 * such as zero-width and bidi controls, the soft hyphen, variation selectors, Hangul fillers
 * and the tag characters (U+E0000\u2013E007F), which can spell out a hidden instruction in ASCII.
 * Stricter than the peer-message check on purpose: here the user approves every word.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\p{Default_Ignorable_Code_Point}/gu;
const LISTED_HIDDEN_CHARACTERS = 5;

function codePoint(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Why a prompt cannot go to another project, or undefined when the dialog shows all of it. */
export function crossProjectPromptProblem(prompt: string): string | undefined {
  const lines = prompt.split(/\r\n|[\r\n\u2028\u2029]/).length;
  if (prompt.length > CROSS_PROJECT_PROMPT_MAX_CHARS || lines > CROSS_PROJECT_PROMPT_MAX_LINES)
    return (
      `A task in another project takes a prompt of at most ${CROSS_PROJECT_PROMPT_MAX_CHARS} characters and ${CROSS_PROJECT_PROMPT_MAX_LINES} lines, ` +
      `so the user reads all of it before allowing it; this one has ${prompt.length} characters and ${lines} line${lines === 1 ? '' : 's'}. ` +
      'Shorten it and call again with a new requestId; put longer details in an issue the new task can read.'
    );
  const hidden = [...new Set(prompt.match(HIDDEN_CHARACTER))];
  if (hidden.length === 0) return undefined;
  const listed = hidden.slice(0, LISTED_HIDDEN_CHARACTERS).map(codePoint).join(', ');
  const more = hidden.length - LISTED_HIDDEN_CHARACTERS;
  return (
    'A task in another project takes a prompt the user can see all of before allowing it, ' +
    `but this one holds characters a dialog does not show: ${listed}${more > 0 ? ` and ${more} more` : ''}. ` +
    'These are invisible or control characters, such as zero-width spaces, bidi controls, tag characters, ' +
    'variation selectors (including the one in emoji such as \u2764\ufe0f) or terminal escapes. ' +
    'Rewrite the prompt in plain visible text and call again with a new requestId.'
  );
}

/** The confirmation dialog's headline and body. */
export function crossProjectTaskDialog(request: CrossProjectTaskRequest): {
  message: string;
  detail: string;
} {
  const { docker, targetProjectName } = request;
  const sandbox = !docker
    ? 'none, the agent runs directly on this computer'
    : docker.imageOf === 'target'
      ? `Docker, image ${docker.image ?? 'default'}, built from the Dockerfile of "${targetProjectName}"`
      : `Docker, image ${docker.image ?? 'default'}, as the asking task` +
        (docker.targetImageNotBuilt
          ? `, because "${targetProjectName}" has its own Dockerfile but its image is not built`
          : '');
  return {
    message: `An agent in project "${request.projectName}" wants to create a task in project "${request.targetProjectName}".`,
    // Names and prompts come from agents, so they stay out of the headline the user acts on.
    detail: [
      `Asking task: ${request.creatorTaskName.slice(0, 80)}`,
      `New task: ${request.name.slice(0, 80)}`,
      'Permission prompts: on, as for every task an agent creates in another project',
      `Sandbox: ${sandbox}`,
      '',
      'Prompt, in full:',
      request.prompt,
      '',
      `If you allow it, the task starts in "${request.targetProjectName}" with the asking agent, and you review it like any other task.`,
    ].join('\n'),
  };
}

const LISTED_PROJECTS = 30;

function describe(projects: readonly TaskProject[], withIds: boolean): string {
  const shown = projects
    .slice(0, LISTED_PROJECTS)
    .map((p) => (withIds ? `"${p.name}" (id ${p.id})` : `"${p.name}"`));
  const more = projects.length - shown.length;
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/**
 * Finds the project an agent named, by exact id or by name ignoring case. Agents usually
 * know a project by name ("phpstan"), so an unknown or ambiguous name returns an error
 * message that lists the choices.
 */
export function resolveTaskProject(
  projects: readonly TaskProject[],
  ref: string,
): TaskProject | string {
  const byId = projects.find((p) => p.id === ref);
  if (byId) return byId;
  const wanted = ref.trim().toLowerCase();
  const byName = projects.filter((p) => p.name.trim().toLowerCase() === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1)
    return `Several projects are named "${ref}"; pass the id of one of them as project: ${describe(byName, true)}`;
  return projects.length
    ? `No project is named "${ref}". Projects: ${describe(projects, false)}`
    : `No project is named "${ref}"`;
}
