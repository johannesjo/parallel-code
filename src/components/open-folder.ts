import { errMessage } from '../lib/log';
import { openInEditor, revealItemInDir } from '../lib/shell';
import { store } from '../store/core';
import { showNotification } from '../store/notification';

/** Opens a project's folder in the configured editor, else shows it in the file manager. */
export function openProjectFolder(path: string): void {
  const action = store.editorCommand
    ? openInEditor(store.editorCommand, path)
    : revealItemInDir(path);
  action.catch((err) =>
    showNotification(`Could not open project folder: ${errMessage(err)}`, { tone: 'error' }),
  );
}
