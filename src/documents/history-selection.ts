import { createSignal } from 'solid-js';
import { documentStore, setDocumentView } from './store';
import type { DocumentHistoryEntry } from './types';

// Which version the main area shows in place of the document. The store's
// `view` says whether it is showing; this says which one.
const [picked, setPicked] = createSignal<DocumentHistoryEntry | null>(null);
const [refreshes, setRefreshes] = createSignal(0);

/** The version on screen in the main area; null while the document is. */
export function selectedVersion(): DocumentHistoryEntry | null {
  return documentStore.view === 'history' ? picked() : null;
}

/** Back to the document. */
export function leaveVersion(): void {
  setPicked(null);
  setDocumentView('document');
}

/** Shows a version's changes; the one already showing goes back to the document. */
export function toggleVersion(entry: DocumentHistoryEntry): void {
  if (selectedVersion()?.sha === entry.sha) return leaveVersion();
  setPicked(entry);
  setDocumentView('history');
}

/** Read by the version list, which fetches again when it changes. */
export const historyRefreshes = refreshes;

/** Asks the version list to fetch again, e.g. after a version was undone. */
export function refreshHistory(): void {
  setRefreshes((n) => n + 1);
}
