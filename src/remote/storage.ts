// Phone browsers may deny storage. Drafts still work for this page in that case.
export function readLocal(key: string): string {
  try {
    return localStorage.getItem(`parallel-mobile:${key}`) ?? '';
  } catch {
    return '';
  }
}

/** Where the unsent message to a project's Project chat is kept. Its terminal, its chat
 *  and the screen of one that does not run share it. */
export function projectChatDraftKey(projectId: string): string {
  return `reply:project-chat:${projectId}`;
}

export function writeLocal(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(`parallel-mobile:${key}`, value);
    else localStorage.removeItem(`parallel-mobile:${key}`);
  } catch {
    // Storage is optional; don't prevent replying when it is unavailable.
  }
}
