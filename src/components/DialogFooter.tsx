import { createMemo, Show, type JSX } from 'solid-js';
import { AlertIcon } from './icons';

interface DialogFooterProps {
  /** Shown beside the buttons in an always-present alert slot, so it never shifts them. */
  error?: string | null;
  /** Quiet text beside the buttons, before any error. */
  note?: JSX.Element;
  /** The note names what to fix before the main action can run, so it stands out. */
  noteBlocks?: boolean;
  /** Button beside a blocking note that fixes what it names. */
  noteAction?: JSX.Element;
  /** Left-aligned action set apart from the main ones, e.g. Delete. */
  start?: JSX.Element;
  style?: JSX.CSSProperties;
  children: JSX.Element;
}

/**
 * Action row for dialogs. Buttons inside use `btn-secondary`, `btn-primary`
 * or `btn-danger`; the footer gives them one size and look.
 */
export function DialogFooter(props: DialogFooterProps) {
  // The row stays once a blocker took it: one that clears, say after a push,
  // must not pull the buttons, and a centred dialog with them, up.
  const blockerRow = createMemo((had: boolean) => had || !!(props.noteBlocks && props.note), false);
  return (
    <div class="dialog-footer" style={props.style}>
      {props.start}
      <span class="dialog-footer-lead" classList={{ 'dialog-footer-lead--blocks': blockerRow() }}>
        <Show when={props.noteBlocks && props.note} fallback={props.note}>
          <span class="dialog-footer-blocker-row">
            <span class="dialog-footer-blocker">
              <AlertIcon size={14} />
              {props.note}
            </span>
            {props.noteAction}
          </span>
        </Show>
        {/* Always in the DOM: screen readers announce changes to a live region,
            not one inserted along with its message. */}
        <span role="alert" class="dialog-footer-error">
          {props.error}
        </span>
      </span>
      {/* One group, so a footer too narrow for everything moves the note above
          the buttons rather than splitting the buttons across rows. */}
      <span class="dialog-footer-actions">{props.children}</span>
    </div>
  );
}
