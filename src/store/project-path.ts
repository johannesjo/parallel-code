import { store } from './core';

/** The project a task worktree or project folder belongs to, for one-off agent
 *  calls that know only the folder they run in. */
export function projectIdForPath(path: string): string | undefined {
  const task = Object.values(store.tasks).find((t) => t.worktreePath === path);
  return task?.projectId ?? store.projects.find((p) => p.path === path)?.id;
}

/** The task whose worktree is `path`, so a one-off agent call run there counts
 *  toward that task in the Resources panel. A project folder shared by several
 *  direct-mode tasks names none of them. */
export function taskIdForPath(path: string): string | undefined {
  const tasks = Object.values(store.tasks).filter((t) => t.worktreePath === path);
  return tasks.length === 1 ? tasks[0]?.id : undefined;
}
