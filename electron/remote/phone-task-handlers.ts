import type { ApiRequest } from './api-request.js';
import { queryFilePath, replyWith, withPairedBody } from './phone-request.js';
import { newerNotes, versionedNotes, type NotesEdit } from './task-notes.js';

const MAX_NOTES_BYTES = 100 * 1024;
// Several failed jobs at 4,000 log characters each; the chat route allows the same.
const FIX_CI_MAX_PROMPT_CHARS = 60_000;
const FIX_CI_MAX_BODY_BYTES = 256 * 1024;
// The cloud prompt becomes one argv entry; Windows caps a whole command line near 32k characters.
const CLOUD_MAX_PROMPT_CHARS = 8_000;

/** The same changes the desktop's diff view shows. Read-only, like notes:
 *  the view-only token already streams the terminals that made them. */
export function readTaskDiff(ctx: ApiRequest, taskId: string): void {
  const { getTaskDiff } = ctx.opts;
  if (!getTaskDiff) return ctx.reply(503, { error: 'diff unavailable' });
  replyWith(ctx, getTaskDiff(taskId));
}

/** Answer with a file of the task, or refuse with the desktop's reason. */
function replyWithFile(ctx: ApiRequest, pending: Promise<unknown>): void {
  pending
    .then((body) => ctx.reply(200, body))
    .catch((err: unknown) =>
      ctx.reply(400, { error: err instanceof Error ? err.message : String(err) }),
    );
}

/** Screenshots and generated images: the folder's newest. Read-only like the diff,
 *  and confined to the task folder. */
export function listTaskImages(ctx: ApiRequest, taskId: string): void {
  const { getTaskImage, listTaskImages: list } = ctx.opts;
  if (!getTaskImage || !list) return ctx.reply(503, { error: 'images unavailable' });
  replyWithFile(
    ctx,
    list(taskId).then((images) => ({ images })),
  );
}

/** One image the chat links to or the diff changed, confined to the task folder. */
export function readTaskImage(ctx: ApiRequest, taskId: string): void {
  const { getTaskImage, listTaskImages: list } = ctx.opts;
  if (!getTaskImage || !list) return ctx.reply(503, { error: 'images unavailable' });
  const filePath = queryFilePath(ctx);
  if (filePath === null) return;
  replyWithFile(
    ctx,
    getTaskImage(taskId, filePath).then((dataUrl) => ({ dataUrl })),
  );
}

/** A text file the chat links to. Unlike a diff or an image this can name any
 *  source file, so it needs the paired token, not just the connection link. */
export function readTaskFile(ctx: ApiRequest, taskId: string): void {
  const { getTaskFile } = ctx.opts;
  if (!getTaskFile) return ctx.reply(503, { error: 'files unavailable' });
  const filePath = queryFilePath(ctx);
  if (filePath !== null) replyWithFile(ctx, getTaskFile(taskId, filePath));
}

/** Closing stops the task's agents and removes its worktree, so it needs
 *  the paired token. Without `force` the desktop refuses when work would
 *  be lost and answers 409 with its Close task dialog's warnings. */
export function closeTask(ctx: ApiRequest, taskId: string): void {
  const { reply } = ctx;
  const close = ctx.opts.closeTaskFromMobile;
  if (!close) return reply(503, { error: 'task close unavailable' });
  withPairedBody(ctx, (body) => {
    if (body.force !== undefined && typeof body.force !== 'boolean')
      return reply(400, { error: 'force must be a boolean' });
    close(taskId, body.force === true)
      .then((result) =>
        result.closed
          ? reply(200, { ok: true })
          : reply(409, { error: 'closing would lose work', warnings: result.warnings }),
      )
      .catch((err) => reply(500, { error: String(err) }));
  });
}

export function readTaskNotes(ctx: ApiRequest, taskId: string): void {
  if (!ctx.opts.getTaskNotes) return ctx.reply(503, { error: 'notes unavailable' });
  replyWith(ctx, ctx.opts.getTaskNotes(taskId).then(versionedNotes));
}

/** The edit in a phone's request, or null after refusing it. */
function notesEdit(ctx: ApiRequest, { notes, base }: Record<string, unknown>): NotesEdit | null {
  if (typeof notes !== 'string') ctx.reply(400, { error: 'notes must be a string' });
  else if (base !== undefined && typeof base !== 'string')
    ctx.reply(400, { error: 'base must be a string' });
  else if (Buffer.byteLength(notes, 'utf8') > MAX_NOTES_BYTES)
    ctx.reply(400, { error: `notes must be ${MAX_NOTES_BYTES} bytes or fewer` });
  else return { notes, base };
  return null;
}

/** Notes land in the desktop UI and can be sent to an agent as a prompt, so
 *  writing them needs the paired token, like every other write. Answers 409 with
 *  the desktop's notes when saving would lose a change made there. */
export function writeTaskNotes(ctx: ApiRequest, taskId: string): void {
  const { reply } = ctx;
  const { getTaskNotes, setTaskNotes } = ctx.opts;
  if (!getTaskNotes || !setTaskNotes) return reply(503, { error: 'notes unavailable' });
  const save = async (edit: NotesEdit) => {
    // shortcut: a key pressed on the desktop between this read and the write is
    // lost — compare in the renderer if that ever happens.
    const newer = newerNotes(await getTaskNotes(taskId), edit);
    if (newer) return reply(409, { error: 'These notes changed on your computer.', ...newer });
    await setTaskNotes(taskId, edit.notes);
    reply(200, { ok: true, version: versionedNotes(edit.notes).version });
  };
  // Cap the body generously above MAX_NOTES_BYTES so the precise byte
  // check in notesEdit is the effective limit (readJsonBody's 64 KB default
  // would otherwise reject valid large notes with a generic "Body too
  // large"). The 2x headroom covers JSON escaping of quotes/newlines in
  // a full-size note; the exact limit is enforced on the decoded string.
  const maxBytes = MAX_NOTES_BYTES * 2 + 4096;
  const act = (body: Record<string, unknown>) => {
    const edit = notesEdit(ctx, body);
    if (edit) save(edit).catch((err: unknown) => reply(500, { error: String(err) }));
  };
  withPairedBody(ctx, act, maxBytes);
}

/** Phones render these checks verbatim before merging; the merge itself is
 *  the paired-only write below. */
export function readMergeReadiness(ctx: ApiRequest, taskId: string): void {
  const { getMergeReadiness } = ctx.opts;
  if (!getMergeReadiness) return ctx.reply(503, { error: 'readiness unavailable' });
  replyWith(ctx, getMergeReadiness(taskId));
}

/** Merging runs real git against the base branch, so it needs the paired
 *  token. `cleanup` is opt-in and defaults off, so a tap never deletes a
 *  worktree or branch the way the desktop checkbox explicitly allows. */
export function mergeTask(ctx: ApiRequest, taskId: string): void {
  const { mergeTaskFromMobile } = ctx.opts;
  if (!mergeTaskFromMobile) return ctx.reply(503, { error: 'task merge unavailable' });
  withPairedBody(ctx, (body) => {
    for (const flag of ['squash', 'cleanup', 'setAside'])
      if (body[flag] !== undefined && typeof body[flag] !== 'boolean')
        return ctx.reply(400, { error: `${flag} must be a boolean` });
    replyWith(
      ctx,
      mergeTaskFromMobile({
        taskId,
        squash: body.squash === true,
        cleanup: body.cleanup === true,
        setAside: body.setAside === true,
      }).then(({ kept }) => ({ ok: true, kept })),
    );
  });
}

// Fix CI: reading builds the desktop's failed-checks prompt; sending passes the
// text the phone showed back to the agent. The log tails are untrusted GitHub
// content, so the user reads (and may edit) them before the agent does.
export function readFixCiPrompt(ctx: ApiRequest, taskId: string): void {
  const { getFixCiPrompt, sendFixCiPrompt: send } = ctx.opts;
  if (!getFixCiPrompt || !send) return ctx.reply(503, { error: 'fix CI unavailable' });
  replyWith(
    ctx,
    getFixCiPrompt(taskId).then((prompt) => ({ prompt })),
  );
}

export function sendFixCiPrompt(ctx: ApiRequest, taskId: string): void {
  const { getFixCiPrompt, sendFixCiPrompt: send } = ctx.opts;
  if (!getFixCiPrompt || !send) return ctx.reply(503, { error: 'fix CI unavailable' });
  const act = ({ prompt }: Record<string, unknown>) => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > FIX_CI_MAX_PROMPT_CHARS)
      return ctx.reply(400, { error: 'prompt must be a non-empty string' });
    replyWith(
      ctx,
      send(taskId, prompt).then(() => ({ ok: true })),
    );
  };
  withPairedBody(ctx, act, FIX_CI_MAX_BODY_BYTES);
}

// Cloud handoff: reading says whether the task can continue on claude.ai, with the
// desktop's default prompt; starting optionally pushes the branch, then starts the
// session in a desktop terminal. Paired only: it pushes and launches a program.
export function readCloudHandoff(ctx: ApiRequest, taskId: string): void {
  const { getCloudHandoff, startCloudHandoff: start } = ctx.opts;
  if (!getCloudHandoff || !start) return ctx.reply(503, { error: 'cloud handoff unavailable' });
  replyWith(ctx, getCloudHandoff(taskId));
}

export function startCloudHandoff(ctx: ApiRequest, taskId: string): void {
  const { reply } = ctx;
  const { getCloudHandoff, startCloudHandoff: start } = ctx.opts;
  if (!getCloudHandoff || !start) return reply(503, { error: 'cloud handoff unavailable' });
  withPairedBody(ctx, ({ prompt, push, commit }) => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > CLOUD_MAX_PROMPT_CHARS)
      return reply(400, { error: 'prompt must be a non-empty string' });
    if (typeof push !== 'boolean') return reply(400, { error: 'push must be a boolean' });
    if (commit !== undefined && typeof commit !== 'boolean')
      return reply(400, { error: 'commit must be a boolean' });
    replyWith(
      ctx,
      start({ taskId, prompt, push, commit: commit === true }).then(() => ({ ok: true })),
    );
  });
}
