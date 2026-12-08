export const isMac = navigator.userAgent.includes('Mac');

/** The OS as Node names it, for checks the renderer shares with the main process. */
export const platform = isMac
  ? 'darwin'
  : navigator.userAgent.includes('Windows')
    ? 'win32'
    : 'linux';

/** Height of the window chrome drawn over the top of the page: the native
 *  traffic-light strip on macOS, the app's own title bar everywhere else.
 *  The macOS value matches trafficLightPosition in electron/window-chrome.ts. */
export const windowChromeTopInset = isMac ? 32 : 34;

/** Display name for the primary modifier key: "Cmd" on macOS, "Ctrl" elsewhere. */
export const mod = isMac ? 'Cmd' : 'Ctrl';

/** Display name for the Alt/Option key: "Opt" on macOS, "Alt" elsewhere. */
export const alt = isMac ? 'Opt' : 'Alt';
