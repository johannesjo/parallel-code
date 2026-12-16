/** What the user is asked before a session starts a task in another project. */
export interface CrossProjectCreateRequest {
  sessionInstanceId: string;
  taskName: string;
  projectName: string;
  targetProjectId: string;
  targetProjectName: string;
  newTaskName: string;
  newTaskPrompt: string;
  /** The answer covers only this task, not the rest of the session. */
  everyTime: boolean;
}

export interface CrossProjectCreates {
  /**
   * Resolves with the user's answer; rejects when no answer came, so the next call asks
   * again. A denial holds for the session even when each task is confirmed, so an agent
   * cannot keep reopening the dialog.
   */
  allowed(request: CrossProjectCreateRequest): Promise<boolean>;
  /** Drops answers of sessions that ended; a relaunch is a new session and asks again. */
  forget(liveInstances: ReadonlySet<string>): void;
}

const key = (sessionInstanceId: string, projectId: string) =>
  JSON.stringify([sessionInstanceId, projectId]);

/**
 * Starting tasks in another project, confirmed by the user once per session and project,
 * or for each task when `everyTime` is set. Unlike reads, the agent waits for the answer.
 */
export function createCrossProjectCreates(
  confirm: (request: CrossProjectCreateRequest) => Promise<boolean>,
): CrossProjectCreates {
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
    async allowed(request) {
      const id = key(request.sessionInstanceId, request.targetProjectId);
      const known = answers.get(id);
      // Per task, only a denial carries over: an allow or a failed dialog asks this task anew.
      if (known && !(request.everyTime && (await known.catch(() => true)))) return known;
      const answer = ask(request);
      answers.set(id, answer);
      // Forget an allow given for one task, and a dialog that never answered.
      answer.then(
        (allowed) => {
          // A later request may have replaced the entry while this dialog waited its turn.
          if (!allowed) answers.set(id, answer);
          else if (request.everyTime && answers.get(id) === answer) answers.delete(id);
        },
        () => {
          if (answers.get(id) === answer) answers.delete(id);
        },
      );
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
