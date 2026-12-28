/** Shown when notes edited on the phone also changed on the computer: the user picks one. */
export function NotesConflict(props: {
  desktopNotes: string;
  busy: boolean;
  onUseDesktop: () => void;
  onReplace: () => void;
}) {
  return (
    <section class="mobile-error mobile-notes-conflict" role="alert">
      <p>
        These notes changed on your computer after you opened them here. Nothing is saved yet, and
        your text is still below.
      </p>
      <details open>
        <summary>Notes on your computer</summary>
        <pre>{props.desktopNotes || '(empty)'}</pre>
      </details>
      <div class="mobile-notes-conflict-actions">
        <button class="mobile-button" disabled={props.busy} onClick={() => props.onUseDesktop()}>
          Use the computer’s notes
        </button>
        <button class="mobile-button" disabled={props.busy} onClick={() => props.onReplace()}>
          Replace with mine
        </button>
      </div>
    </section>
  );
}
