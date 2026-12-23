export const isMac = navigator.userAgent.includes('Mac');

/** The OS under Node's name for it, for checks shared with the main process. */
export const osPlatform = navigator.userAgent.includes('Windows')
  ? 'win32'
  : isMac
    ? 'darwin'
    : 'linux';

/** Height of the window chrome drawn over the top of a view that fills the window:
 *  the native traffic-light strip on macOS. Everywhere else such a view starts below
 *  the app's own title bar (`--full-window-top` in styles.css), so nothing is drawn over it.
 *  The macOS value matches trafficLightPosition in electron/window-chrome.ts. */
export const windowChromeTopInset = isMac ? 32 : 0;

/** Display name for the primary modifier key: "Cmd" on macOS, "Ctrl" elsewhere. */
export const mod = isMac ? 'Cmd' : 'Ctrl';

/** Display name for the Alt/Option key: "Opt" on macOS, "Alt" elsewhere. */
export const alt = isMac ? 'Opt' : 'Alt';
