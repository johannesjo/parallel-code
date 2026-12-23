import { Show, createEffect, createUniqueId, useContext, type JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { DialogFooter } from './DialogFooter';
import { StableLabel } from './StableLabel';
import { theme } from '../lib/theme';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** Shown before the title, e.g. the mark of the service the dialog hands work to. */
  titleIcon?: JSX.Element;
  message: string | JSX.Element;
  confirmLabel?: string;
  /** Shown before the confirm label; the loading spinner takes its place. */
  confirmIcon?: JSX.Element;
  cancelLabel?: JSX.Element;
  confirmLoading?: boolean;
  /** Text whose room the confirm button keeps while it loads, so the buttons beside it stay put. */
  confirmReserve?: string;
  danger?: boolean;
  confirmDisabled?: boolean;
  /**
   * Keeps a disabled confirm in the Tab order (aria-disabled), so a typed key
   * sequence lands on it whether or not the dialog has finished loading.
   */
  confirmFocusable?: boolean;
  autoFocusCancel?: boolean;
  width?: string;
  /** Short text at the start of the footer, e.g. why the confirm button is disabled. */
  footerNote?: JSX.Element;
  /** The footer note names what to fix before confirming, so it stands out. */
  footerNoteBlocks?: boolean;
  /** Button beside a blocking footer note that fixes what it names. */
  footerNoteAction?: JSX.Element;
  /** Further buttons between Cancel and the confirm button, e.g. an alternative action. */
  extraActions?: JSX.Element;
  /** When set, takes precedence over the auto-generated title id. */
  labelledBy?: string;
  describedBy?: string;
  /** False while a stray click beside the dialog would throw work away, as in Dialog. */
  closeOnBackdrop?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Escape, or a click beside the dialog. As Cancel, unless that stops something running. */
  onDismiss?: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  let cancelRef: HTMLButtonElement | undefined;
  const generatedTitleId = createUniqueId();
  const useGeneratedId = () => props.labelledBy === undefined;

  const confirmLabel = () => props.confirmLabel ?? 'Confirm';

  const hidden = useContext(DialogsHiddenContext);
  let autoFocused = false;

  // Auto-focus the cancel button (or let Dialog's panel get focus)
  createEffect(() => {
    if (!props.open) {
      autoFocused = false;
      return;
    }
    // Hidden with its background task, focus belongs to the task on screen; once
    // shown it is focused here the first time, after that Dialog restores it.
    if (hidden() || autoFocused) return;
    autoFocused = true;
    const focusCancelBtn = props.autoFocusCancel ?? true;

    // Blur whatever is focused outside the dialog (e.g. the button that
    // triggered this dialog) so our programmatic focus call sticks.
    (document.activeElement as HTMLElement)?.blur?.();

    // Focus the cancel button after the Dialog panel renders.
    requestAnimationFrame(() => {
      if (focusCancelBtn) cancelRef?.focus();
    });
  });

  return (
    <Dialog
      open={props.open}
      onClose={() => (props.onDismiss ?? props.onCancel)()}
      closeOnBackdrop={props.closeOnBackdrop}
      width={props.width}
      labelledBy={props.labelledBy ?? generatedTitleId}
      describedBy={props.describedBy}
    >
      <h2
        id={useGeneratedId() ? generatedTitleId : undefined}
        style={{
          'flex-shrink': '0',
          margin: '0',
          'font-size': '17px',
          color: theme.fg,
          'font-weight': '600',
          display: 'flex',
          'align-items': 'center',
          gap: '8px',
        }}
      >
        {props.titleIcon}
        {props.title}
      </h2>

      {/* Only the message scrolls; title and buttons stay in view, so a long
          dialog never hides its actions. */}
      <div
        data-dialog-scroll
        style={{
          flex: '1 1 auto',
          'min-height': '0',
          'overflow-y': 'auto',
          // Reach into the panel's 28px padding so the scrollbar sits at its
          // edge while the content keeps its alignment with the title.
          'margin-right': '-24px',
          'padding-right': '24px',
          'font-size': '14px',
          color: theme.fgMuted,
          'line-height': '1.5',
        }}
      >
        {props.message}
      </div>

      <DialogFooter
        note={props.footerNote}
        noteBlocks={props.footerNoteBlocks}
        noteAction={props.footerNoteAction}
        style={{ 'padding-top': '4px' }}
      >
        <button
          ref={cancelRef}
          type="button"
          class="btn-secondary"
          onClick={() => props.onCancel()}
        >
          {props.cancelLabel ?? 'Cancel'}
        </button>
        {props.extraActions}
        <button
          type="button"
          class={props.danger ? 'btn-danger' : 'btn-primary'}
          disabled={!props.confirmFocusable && props.confirmDisabled}
          aria-disabled={props.confirmFocusable ? !!props.confirmDisabled : undefined}
          onClick={() => {
            if (!props.confirmDisabled) props.onConfirm();
          }}
          style={{ gap: '8px' }}
          title={props.confirmLabel}
        >
          <Show when={props.confirmLoading} fallback={props.confirmIcon}>
            <span class="inline-spinner" aria-hidden="true" />
          </Show>
          <Show
            when={props.confirmLoading && props.confirmReserve}
            fallback={<span class="dialog-footer-label">{confirmLabel()}</span>}
          >
            {(reserve) => <StableLabel text={confirmLabel()} reserve={reserve()} />}
          </Show>
        </button>
      </DialogFooter>
    </Dialog>
  );
}
