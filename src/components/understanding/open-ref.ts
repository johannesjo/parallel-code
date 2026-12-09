import type { ChangesLink } from '../file-link-menu';
import { errMessage, warn as logWarn } from '../../lib/log';
import { openFileInEditor } from '../../lib/shell';
import type { TourRef } from '../../lib/understanding-tour';
import { store } from '../../store/store';

/** Opens a tour card's ref in the reader's editor; a failure is only logged, the click has no place to show it. */
export function openRefInEditor(worktreePath: string, ref: TourRef, scope: string): void {
  const at = { line: ref.line, editorCommand: store.editorCommand.trim() };
  void openFileInEditor(worktreePath, ref.filePath, at).catch((error) =>
    logWarn(scope, 'Could not open reference', { error: errMessage(error) }),
  );
}

/** Refs to changed code open its diff, so the reader can check the claim; others open the editor. */
export function openTourRef(
  ref: TourRef,
  place: { changes: ChangesLink | undefined; worktreePath: string },
): void {
  if (place.changes?.has(ref.filePath)) place.changes.open(ref.filePath, ref.line);
  else openRefInEditor(place.worktreePath, ref, 'understandingTour');
}
