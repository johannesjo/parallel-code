/** What the user is asked before a session starts a task in another project. */
export interface CrossProjectCreateRequest {
  sessionInstanceId: string;
  taskId: string;
  taskName: string;
  projectName: string;
  targetProjectId: string;
  targetProjectName: string;
  newTaskName: string;
  newTaskPrompt: string;
}

/** The container a task in another project runs in; null when it runs on the host. */
export type CrossProjectSandbox = {
  /** Undefined for the default image. */
  image?: string;
  /** 'target' when the image is the target project's own, 'creator' when the asking task's. */
  imageOf: 'target' | 'creator';
  /** Set when the target has its own Dockerfile but its image is not built. */
  targetImageNotBuilt?: true;
} | null;

/** The request as its dialog shows it, with the sandbox its task gets. */
export interface CrossProjectCreateConfirmation extends CrossProjectCreateRequest {
  sandbox: CrossProjectSandbox;
}

export interface CrossProjectCreates {
  /** Off until the user turns the setting on; turning it off forgets every answer. */
  setEnabled(enabled: boolean): void;
  enabled(): boolean;
  /** Whether `allowed` would open a dialog: the session has no answer for the project yet. */
  asks(sessionInstanceId: string, projectId: string): boolean;
  /** Resolves with the user's answer; rejects when no answer came, so the next call asks again. */
  allowed(request: CrossProjectCreateRequest): Promise<boolean>;
  /** Drops answers of sessions that ended; a relaunch is a new session and asks again. */
  forget(liveInstances: ReadonlySet<string>): void;
}

const key = (sessionInstanceId: string, projectId: string) =>
  JSON.stringify([sessionInstanceId, projectId]);

/**
 * The container of a task an agent starts in another project. Docker or the host stays the
 * creator's choice: an agent in a container never starts work outside one. In Docker, the
 * task runs in the target's own image, built from its `.parallel-code/Dockerfile`, when
 * that image is built, since it has the target's toolchain; otherwise in the creator's
 * image, because only the user builds images.
 */
export function crossProjectSandbox(
  creator: { dockerMode?: boolean; dockerImage?: string },
  targetImage: { image: string; built: boolean } | null,
): CrossProjectSandbox {
  if (!creator.dockerMode) return null;
  if (targetImage?.built) return { image: targetImage.image, imageOf: 'target' };
  return {
    ...(creator.dockerImage !== undefined && { image: creator.dockerImage }),
    imageOf: 'creator',
    ...(targetImage && { targetImageNotBuilt: true as const }),
  };
}

/** A prompt the confirmation dialog shows whole, so the user never allows text unseen. */
export const CROSS_PROJECT_PROMPT_MAX_CHARS = 1500;
export const CROSS_PROJECT_PROMPT_MAX_LINES = 30;

/**
 * Characters a dialog or a proposal card draws as nothing, though the new agent reads them:
 * terminal controls (C0 except tab and line breaks, DEL, C1) and every default-ignorable
 * code point, such as zero-width and bidi controls, the soft hyphen, variation selectors,
 * Hangul fillers and the tag characters (U+E0000 to U+E007F), which can spell out a hidden
 * instruction in ASCII. Stricter than `UNSAFE_TEXT`, which lets variation selectors through
 * for emoji: a run of them can carry hidden text too, and this prompt starts work in a
 * project the asking agent does not belong to.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\p{Default_Ignorable_Code_Point}/gu;
const LISTED_HIDDEN_CHARACTERS = 5;

function codePoint(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}

/**
 * Why a prompt cannot go to another project, or undefined when it can. Hidden characters
 * are refused always; the size limit holds only for a prompt the dialog is about to show.
 */
export function crossProjectPromptProblem(
  prompt: string,
  shownInDialog: boolean,
): string | undefined {
  const lines = prompt.split(/\r\n|[\r\n\u2028\u2029]/).length;
  if (
    shownInDialog &&
    (prompt.length > CROSS_PROJECT_PROMPT_MAX_CHARS || lines > CROSS_PROJECT_PROMPT_MAX_LINES)
  )
    return (
      `The user is about to be asked whether this session may start tasks in that project, in a dialog that shows this prompt whole, so it takes at most ${CROSS_PROJECT_PROMPT_MAX_CHARS} characters and ${CROSS_PROJECT_PROMPT_MAX_LINES} lines; ` +
      `this one has ${prompt.length} characters and ${lines} line${lines === 1 ? '' : 's'}. ` +
      'Shorten it and call again with a new requestId; put longer details in an issue the new task can read.'
    );
  const hidden = [...new Set(prompt.match(HIDDEN_CHARACTER))];
  if (hidden.length === 0) return undefined;
  const listed = hidden.slice(0, LISTED_HIDDEN_CHARACTERS).map(codePoint).join(', ');
  const more = hidden.length - LISTED_HIDDEN_CHARACTERS;
  return (
    'A task in another project takes a prompt the user can see all of, ' +
    `but this one holds characters that are not shown: ${listed}${more > 0 ? ` and ${more} more` : ''}. ` +
    'These are invisible or control characters, such as zero-width spaces, bidi controls, tag characters, ' +
    'variation selectors (including the one in emoji such as \u2764\ufe0f) or terminal escapes. ' +
    'Rewrite the prompt in plain visible text and call again with a new requestId.'
  );
}

/** Agent-chosen text on one line, so a newline cannot forge lines of the dialog. */
const line = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);

/** The confirmation dialog's headline and body. */
export function crossProjectCreateDialog(request: CrossProjectCreateConfirmation): {
  message: string;
  detail: string;
} {
  const { sandbox, targetProjectName } = request;
  const container = !sandbox
    ? 'none, the agent runs directly on this computer'
    : sandbox.imageOf === 'target'
      ? `Docker, image ${sandbox.image ?? 'default'}, built from the Dockerfile of "${targetProjectName}"`
      : `Docker, image ${sandbox.image ?? 'default'}, as the asking task` +
        (sandbox.targetImageNotBuilt
          ? `, because "${targetProjectName}" has its own Dockerfile but its image is not built`
          : '');
  return {
    message: `An agent in project "${request.projectName}" wants to start a task in project "${targetProjectName}".`,
    // Names and prompts come from agents, so they stay out of the headline the user acts on.
    detail: [
      `Asking task: ${line(request.taskName, 80)}`,
      `New task: ${line(request.newTaskName, 80)}`,
      'Permission prompts: on, as for every task an agent starts in another project',
      `Sandbox: ${container}`,
      '',
      "If you allow it, this agent session can start more tasks in that project until the session ends without asking again. Each uses the asking task's agent in its own worktree, starts with permission prompts on, and runs in Docker exactly when the asking task does.",
      '',
      // Last, so nothing the prompt says can pass for a line of this dialog.
      "This task's prompt, in full:",
      request.newTaskPrompt,
    ].join('\n'),
  };
}

/**
 * Starting tasks in another project, confirmed by the user once per session and project.
 * Unlike reads, the agent waits for the answer.
 */
export function createCrossProjectCreates(
  confirm: (request: CrossProjectCreateRequest) => Promise<boolean>,
): CrossProjectCreates {
  let enabled = false;
  // Shared while the dialog is open, so concurrent requests of one session ask once.
  const answers = new Map<string, Promise<boolean>>();
  // One dialog at a time, so several agents asking at once don't stack native dialogs.
  let queue: Promise<unknown> = Promise.resolve();

  function ask(request: CrossProjectCreateRequest): Promise<boolean> {
    const answer = queue.then(() => confirm(request));
    queue = answer.catch(() => undefined);
    return answer;
  }

  return {
    setEnabled(next) {
      if (!next) answers.clear();
      enabled = next;
    },
    enabled: () => enabled,
    asks: (sessionInstanceId, projectId) => !answers.has(key(sessionInstanceId, projectId)),
    async allowed(request) {
      const id = key(request.sessionInstanceId, request.targetProjectId);
      const known = answers.get(id);
      if (known) return known;
      const answer = ask(request);
      answers.set(id, answer);
      // Forget a dialog that never answered, so the next call asks again.
      answer.catch(() => {
        if (answers.get(id) === answer) answers.delete(id);
      });
      return answer;
    },
    forget(liveInstances) {
      for (const id of answers.keys()) {
        const [instance] = JSON.parse(id) as [string, string];
        if (!liveInstances.has(instance)) answers.delete(id);
      }
    },
  };
}
