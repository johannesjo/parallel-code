// Keeps a phone from overwriting notes that changed on the desktop after the phone loaded them.

import { createHash } from 'crypto';
import type { RemoteTaskNotes } from './protocol.js';

/** The notes with a name for exactly this text, which a phone sends back when it saves. */
export function versionedNotes(notes: string): RemoteTaskNotes {
  return { notes, version: createHash('sha256').update(notes).digest('hex') };
}

export interface NotesEdit {
  notes: string;
  /** Version of the text the phone edited; phone apps from before this check send none. */
  base: string | undefined;
}

/** The desktop's notes if saving the edit would lose a change made there, else null. */
export function newerNotes(current: string, edit: NotesEdit): RemoteTaskNotes | null {
  // The same text again is a save whose answer got lost on the way.
  if (edit.base === undefined || current === edit.notes) return null;
  const desktop = versionedNotes(current);
  return desktop.version === edit.base ? null : desktop;
}
