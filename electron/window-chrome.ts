import type { BrowserWindowConstructorOptions } from 'electron';

type ChromeOptions = Pick<
  BrowserWindowConstructorOptions,
  'frame' | 'roundedCorners' | 'titleBarStyle' | 'trafficLightPosition'
>;

/**
 * Per-platform window frame options for the main window.
 *
 * Options that don't apply are left out, never set to `undefined`: Electron
 * reads a present-but-undefined boolean as `false`, and `roundedCorners: false`
 * on the macOS hiddenInset window makes it borderless, which removes the
 * traffic-light buttons.
 */
export function windowChromeOptions(platform: NodeJS.Platform): ChromeOptions {
  if (platform === 'darwin') {
    return {
      frame: true,
      titleBarStyle: 'hiddenInset',
      // Centre the 16px-tall traffic-light buttons on the renderer's 32px
      // `.mac-titlebar-spacer` row (y + 8 = 16), so they line up with the
      // workspace controls beside them; x keeps hiddenInset's default inset.
      // Keep in sync with that row's height (windowChromeTopInset).
      // shortcut: holds at 100% UI scale only, since webFrame zoom scales the
      // row but not the native buttons — move them on zoom change if that matters.
      trafficLightPosition: { x: 12, y: 8 },
    };
  }
  // Electron 43+ rounds a frameless window's corners on Linux, which would
  // clip the square border the renderer draws (`data-window-border`). Linux
  // only, the one platform where 43 changed the look: Windows 11 already
  // rounded them before 43, and leaving the key out keeps that.
  if (platform === 'linux') return { frame: false, roundedCorners: false };
  return { frame: false };
}
