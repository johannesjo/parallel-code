import { describe, expect, it } from 'vitest';
import { windowChromeOptions } from './window-chrome.js';

describe('windowChromeOptions', () => {
  // Electron reads a key that is present but undefined as `false` for boolean
  // options, so an `undefined` here is not the same as leaving it out.
  it.each(['darwin', 'win32', 'linux'] as const)(
    'sets no option to undefined on %s',
    (platform) => {
      const options = windowChromeOptions(platform);
      for (const [key, value] of Object.entries(options)) {
        expect(value, key).not.toBeUndefined();
      }
    },
  );

  it('keeps the native frame and inset traffic lights on macOS', () => {
    expect(windowChromeOptions('darwin')).toStrictEqual({
      frame: true,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 12, y: 8 },
    });
  });

  it('draws its own square-cornered frame on Linux', () => {
    expect(windowChromeOptions('linux')).toStrictEqual({ frame: false, roundedCorners: false });
  });

  it('draws its own frame on Windows', () => {
    expect(windowChromeOptions('win32')).toStrictEqual({ frame: false });
  });
});
