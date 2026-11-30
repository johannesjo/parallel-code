import { batch, createEffect, createMemo, createSignal, on } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { diffFingerprint } from '../../lib/diff-excerpt';
import { invoke } from '../../lib/ipc';
import { errMessage, warn } from '../../lib/log';
import { citationsThatHold } from '../../lib/tour-citations';
import type { SavedTourNote, SavedTourNotes } from '../types';
import { noteId } from './tour-notes';

export interface TourMarksOptions {
  /** False for a host that saves nothing: its marks last as long as the text stays on screen. */
  keeps: boolean;
  projectPath: () => string;
  documentPath: () => string;
  /** The text the tour is made from; notes are about this text and no other. */
  content: () => string;
}

/**
 * Saved notes as far as the code still bears them out. A finding whose line
 * is gone has nothing left to show for it and is dropped; an answer stays,
 * without the place it named.
 */
async function stillHolding(
  worktreePath: string,
  notes: readonly SavedTourNote[],
): Promise<SavedTourNote[]> {
  const held = await citationsThatHold(
    worktreePath,
    notes.flatMap((note) => (note.cite ? [note.cite] : [])),
  );
  let next = 0;
  return notes.flatMap((note) => {
    if (!note.cite) return [note];
    const cite = held[next++];
    if (cite) return [{ ...note, cite }];
    if (note.kind === 'outdated') return [];
    const { cite: _gone, ...unsourced } = note;
    return [unsourced];
  });
}

/**
 * What the reader marked and ticked on a tour, and what earlier tours of the
 * same text noted. Kept by what a note is about, so a mark outlives the tour
 * it was made on; saved with the document where the host asks for it, so it
 * outlives the view and the app too.
 */
export function createTourMarks(options: TourMarksOptions) {
  const [unclear, setUnclear] = createSignal<ReadonlySet<string>>(new Set());
  const [ticks, setTicks] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [kept, setKept] = createSignal<readonly SavedTourNote[]>([]);
  const textHash = createMemo(() => diffFingerprint(options.content()));
  /** The text the marks are about: this document, as it reads now. */
  const text = createMemo(() =>
    [options.projectPath(), options.documentPath(), textHash()].join('\n'),
  );
  /** The text whose saved notes are in; nothing is saved before, or it would overwrite them unread. */
  const [recalled, setRecalled] = createSignal('');
  let recalling = '';
  /** The notes as last saved or read, to save only what changed. */
  let written = '';

  function take(notes: readonly SavedTourNote[]): void {
    written = JSON.stringify(notes);
    setKept(notes);
    // What the reader did while the notes were read stands.
    setTicks(
      (made) => new Map([...notes.map((note) => [noteId(note), note.ticked] as const), ...made]),
    );
    const marked = notes.filter((note) => note.kind === 'unclear').map(noteId);
    setUnclear((made) => new Set([...made, ...marked]));
  }

  /** Brings in what earlier tours of this text noted; once per text, and again after a failure. */
  async function recall(): Promise<void> {
    const of = text();
    if (!options.keeps || recalled() === of || recalling === of) return;
    recalling = of;
    const projectRoot = options.projectPath();
    const hash = textHash();
    try {
      const saved = await invoke<SavedTourNotes | null>(IPC.LoadDocumentTourNotes, {
        projectRoot,
        documentPath: options.documentPath(),
      });
      const notes = await stillHolding(projectRoot, saved?.textHash === hash ? saved.notes : []);
      // The reader may have moved on to another text meanwhile.
      if (text() !== of) return;
      batch(() => (take(notes), setRecalled(of)));
    } catch (cause) {
      // Left unread and so unsaved: what is in the file stays as it is.
      warn('doc-tour', `Could not read the saved tour notes: ${errMessage(cause)}`);
    } finally {
      if (recalling === of) recalling = '';
    }
  }

  /** Saves the notes as they now stand, when they changed. */
  function keep(notes: SavedTourNote[]): void {
    if (!options.keeps || recalled() !== text()) return;
    const json = JSON.stringify(notes);
    if (json === written) return;
    written = json;
    setKept(notes);
    const saved: SavedTourNotes = { textHash: textHash(), notes };
    invoke(IPC.SaveDocumentTourNotes, {
      projectRoot: options.projectPath(),
      documentPath: options.documentPath(),
      saved,
    }).catch((cause: unknown) => {
      warn('doc-tour', `Could not save the tour notes: ${errMessage(cause)}`);
    });
  }

  // A mark is about words. Once they change, it may be about nothing.
  createEffect(
    on(
      text,
      () => {
        setUnclear(new Set<string>());
        setTicks(new Map<string, boolean>());
        setKept([]);
        setRecalled('');
      },
      { defer: true },
    ),
  );

  return {
    unclear,
    ticks,
    /** What earlier tours noted, and the tour on screen so far; an unclear mark only while it stands. */
    kept: () => kept().filter((note) => note.kind !== 'unclear' || unclear().has(noteId(note))),
    recall,
    keep,
    toggleUnclear(id: string): void {
      setUnclear((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
    setTicked(id: string, ticked: boolean): void {
      setTicks((prev) => new Map(prev).set(id, ticked));
    },
  };
}
