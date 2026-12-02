import { batch } from 'solid-js';
import { VISUALIZATION_LIMITS } from '../../electron/shared/visualization';
import type { VizPage } from '../viz/types';
import { setStore, store } from './core';

export function toggleVisualizations(show?: boolean): void {
  batch(() => {
    setStore('showVisualizations', show ?? !store.showVisualizations);
    // The next opening starts on the page alone.
    if (!store.showVisualizations) setStore('vizSidePanel', false);
  });
}

/**
 * Whether the view shows a task beside its page: the active one, as the board's
 * side panel does, so it follows when the active task changes or closes.
 */
export function vizSidePanelOpen(): boolean {
  const id = store.activeTaskId;
  return (
    store.showVisualizations && store.vizSidePanel && id !== null && store.tasks[id] !== undefined
  );
}

/** Shows the active task beside the view's page; the task to show is whichever becomes active. */
export function openVizSidePanel(): void {
  setStore('vizSidePanel', true);
}

/** Closes the task beside the view's page, also once it went by itself (its task
 *  closed), so the next task to become active does not take its place unasked.
 *  Returns whether one was showing. */
export function closeVizSidePanel(): boolean {
  const open = vizSidePanelOpen();
  setStore('vizSidePanel', false);
  return open;
}

/** Set for one opening of the view: its page is held back instead of run. */
let openStopped = false;

/**
 * Opens the view without running the page it would show. A page can close the
 * view by itself, so one that did it the moment it loaded could otherwise
 * never be removed.
 */
export function openVisualizationsStopped(): void {
  openStopped = true;
  toggleVisualizations(true);
}

/** Whether this opening of the view was asked to hold its page back. True once per request. */
export function takeVisualizationsStopped(): boolean {
  const stopped = openStopped;
  openStopped = false;
  return stopped;
}

export function setActiveVisualization(id: string): void {
  setStore('activeVisualizationId', id);
}

/**
 * Adds a page and makes it the one shown; a page of the same name is replaced.
 * Returns the page's id. Throws a message meant for the user when the page
 * cannot be kept.
 */
export function saveVisualization(name: string, html: string): string {
  const cleanName = name.trim().slice(0, VISUALIZATION_LIMITS.nameLength);
  if (!cleanName) throw new Error('The visualization needs a name.');
  if (!html.trim()) throw new Error('The file is empty.');
  if (html.length > VISUALIZATION_LIMITS.htmlLength)
    throw new Error('The page is too large. Visualizations can be up to 250 KB.');
  const others = store.visualizations.filter((page) => page.name !== cleanName);
  if (others.length >= VISUALIZATION_LIMITS.pages)
    throw new Error('You can keep up to 12 visualizations. Remove one first.');
  // A new id even for a replacement: a page's text never changes under its id,
  // which is what lets autosave watch ids instead of comparing every page.
  const page: VizPage = { id: crypto.randomUUID(), name: cleanName, html };
  batch(() => {
    setStore('visualizations', [...others, page]);
    setStore('activeVisualizationId', page.id);
  });
  return page.id;
}

export function removeVisualization(id: string): void {
  batch(() => {
    setStore(
      'visualizations',
      store.visualizations.filter((page) => page.id !== id),
    );
    if (store.activeVisualizationId === id) setStore('activeVisualizationId', null);
  });
}

/** Records that the user allowed this exact page, named by its digest, to act on agents. */
export function allowVisualizationActions(id: string, digest: string): void {
  setStore('visualizations', (page) => page.id === id, 'grantedDigest', digest);
}

function restorePage(value: unknown): VizPage[] {
  if (typeof value !== 'object' || value === null) return [];
  const { id, name, html, grantedDigest } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()) return [];
  if (typeof html !== 'string' || !html || html.length > VISUALIZATION_LIMITS.htmlLength) return [];
  return [{ id, name, html, ...(typeof grantedDigest === 'string' ? { grantedDigest } : {}) }];
}

/** Saved pages as read back from disk: malformed and surplus ones are dropped. */
export function restoreVisualizations(value: unknown): VizPage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(restorePage).slice(0, VISUALIZATION_LIMITS.pages);
}
