// What changed on the threads of a project page while the user was away, for the marks on
// their rows: kept until the user opens the thread, also past the page. The recap that finds
// it out lives with Project chat, which outlasts the page's tabs (ProjectCatchUp.tsx).

import { createSignal } from 'solid-js';
import type { ThreadUpdate } from './project-catch-up';

type News = ReadonlyMap<string, ThreadUpdate>;
const NONE: News = new Map();
const [byProject, setByProject] = createSignal<Record<string, News>>({});

/** The project's changed threads by task id. */
export const threadNews = (projectId: string): News => byProject()[projectId] ?? NONE;

export function setThreadNews(projectId: string, updates: ThreadUpdate[]): void {
  setByProject((all) => ({ ...all, [projectId]: new Map(updates.map((u) => [u.task.id, u])) }));
}
