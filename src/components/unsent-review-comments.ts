// Which tasks have review comments the user has not sent. They live in the diff or plan viewer
// until then, so whoever closes a task without asking must be able to ask for them.

const viewers = new Map<string, Set<() => boolean>>();

/** Lets a viewer answer for its comments on a task; call the result once it is gone. */
export function noteReviewComments(taskId: string, hasComments: () => boolean): () => void {
  const ofTask = viewers.get(taskId) ?? new Set();
  viewers.set(taskId, ofTask.add(hasComments));
  return () => {
    ofTask.delete(hasComments);
    if (ofTask.size === 0 && viewers.get(taskId) === ofTask) viewers.delete(taskId);
  };
}

export function hasUnsentReviewComments(taskId: string): boolean {
  return [...(viewers.get(taskId) ?? [])].some((hasComments) => hasComments());
}
