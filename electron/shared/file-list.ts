/** `a, b, c and 2 more`: short enough for a message. */
export function fileList(files: string[], max = 5): string {
  const shown = files.slice(0, max).join(', ');
  return files.length > max ? `${shown} and ${files.length - max} more` : shown;
}

const MOVE_IGNORED = 'Git has no copy of them. Move them elsewhere first.';

/**
 * Names the ignored files in a checkout that git would overwrite, and says what to do first. An
 * agent that merges its own work reads it too, so it does not suggest to delete them.
 */
export function ignoredFilesNote(
  what: 'merge' | 'update' | 'rebase' | 'reset' | 'branch switch',
  checkout: string,
  files: string[],
): string {
  // A rebase also comes to files that the task has only taken out of Git again.
  const which = what === 'update' || what === 'rebase' ? 'does not track' : 'ignores';
  const list = fileList(files);
  return `This ${what} would overwrite files in ${checkout} that Git ${which}: ${list}. ${MOVE_IGNORED}`;
}

/** Whether a text has an `ignoredFilesNote` in it. */
export const isAboutIgnoredFiles = (text: string): boolean => text.includes(MOVE_IGNORED);
