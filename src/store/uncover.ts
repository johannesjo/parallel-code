import { closeShownDialogs } from '../lib/dialog-stack';
import { showNotification } from './notification';

/** For what was just opened: closes the dialogs over it, or says that one holding work is in the way. */
export function uncover(what: string): void {
  if (!closeShownDialogs()) showNotification(`Close this dialog to see ${what}`);
}
