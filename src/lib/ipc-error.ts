import { errMessage } from './log';

/** What went wrong in the main process, without the channel name Electron puts before it. */
export function ipcErrMessage(err: unknown): string {
  return errMessage(err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
