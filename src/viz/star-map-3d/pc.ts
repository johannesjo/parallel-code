import type { VizRect, VizSnapshot, VizTask } from '../types';

/** What the app gives every visualization page as `window.parallelCode`, as far as this page uses it. */
export interface PageApi {
  onData(listener: (data: VizSnapshot) => void): () => void;
  openTask(taskId: string): Promise<unknown>;
  answerTask(taskId: string, options: { near?: VizRect }): Promise<unknown>;
  finishTask(taskId: string): Promise<unknown>;
  stopAgent(taskId: string): Promise<unknown>;
  sendMessage(taskId: string, text: string): Promise<unknown>;
  newTask(task: { projectId: string; prompt: string }): Promise<unknown>;
  openNewTask(task: { projectId: string; prompt: string }): Promise<unknown>;
  ui: {
    taskCard(task: VizTask): HTMLElement;
    place(panel: HTMLElement, near: VizRect): void;
  };
}

/** The app puts it there before the page's script runs. */
export const pc = (window as unknown as { parallelCode: PageApi }).parallelCode;

/** An element the page's own markup has; a missing one is a mistake in page.html. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`page.html has no #${id}`);
  return element as T;
}
