// Which model and reasoning level each candidate of a document run uses.

import type { DocumentModelChoice, Project } from '../store/types';

/** "opus · high": how a candidate's model and reasoning level read in the UI. */
export function modelLabel(choice: DocumentModelChoice): string {
  return [choice.model, choice.effort].filter(Boolean).join(' · ');
}

/** The remembered choices for an agent's candidates, first slot first. */
export function documentModelChoices(
  project: Project | undefined,
  agentId: string,
): DocumentModelChoice[] {
  const stored: unknown = project?.documentModels?.[agentId];
  // State saved while the choice was per agent holds one object here.
  return Array.isArray(stored) ? stored : [];
}

/** `list` with slot `index` set to `choice`: dense, and without trailing empty slots. */
export function withModelChoice(
  list: readonly DocumentModelChoice[],
  index: number,
  choice: DocumentModelChoice,
): DocumentModelChoice[] {
  const next = Array.from({ length: Math.max(list.length, index + 1) }, (_, i) => list[i] ?? {});
  next[index] = choice;
  while (next.length > 0 && !next[next.length - 1].model && !next[next.length - 1].effort) {
    next.pop();
  }
  return next;
}
