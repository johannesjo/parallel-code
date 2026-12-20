import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from './ipc';
import { errMessage, warn as logWarn } from './log';

/** Shown next to the checkbox in the Connect phone dialog and in Settings. */
export const KEEP_AWAKE_LABEL =
  'Keep this computer awake while agents work or a phone is connected';

// One signal for both places the setting appears, so they never disagree.
const [enabled, setEnabled] = createSignal(false);
const [loaded, setLoaded] = createSignal(false);
let loading: Promise<void> | undefined;

/** Read the saved setting from the main process once; both checkboxes call this on mount. */
export function loadKeepAwake(): Promise<void> {
  loading ??= invoke<boolean>(IPC.GetKeepAwake).then(
    (value) => {
      setEnabled(value);
      setLoaded(true);
    },
    (error: unknown) => {
      loading = undefined;
      logWarn('keep-awake', 'Could not read the keep-awake setting', { err: errMessage(error) });
    },
  );
  return loading;
}

export const keepAwakeEnabled = enabled;
/** False until the saved value arrives, so the checkbox cannot overwrite it with a default. */
export const keepAwakeLoaded = loaded;

/** Shows the change at once; a failed save flips the checkbox back. */
export async function setKeepAwake(value: boolean): Promise<void> {
  const previous = enabled();
  setEnabled(value);
  try {
    await invoke(IPC.SetKeepAwake, { enabled: value });
  } catch (error) {
    setEnabled(previous);
    logWarn('keep-awake', 'Could not save the keep-awake setting', { err: errMessage(error) });
  }
}
