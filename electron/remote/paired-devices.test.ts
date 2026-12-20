import { describe, expect, it } from 'vitest';
import { deviceNameFromUserAgent, parsePairedDevicesFile } from './paired-devices.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('parsePairedDevicesFile', () => {
  it('loads files written before devices had names', () => {
    expect(parsePairedDevicesFile([HASH_A, HASH_B])).toEqual([{ hash: HASH_A }, { hash: HASH_B }]);
  });

  it('loads named entries with their pairing date', () => {
    const stored = [{ hash: HASH_A, name: 'iPhone · Safari', pairedAt: 1_700_000_000_000 }];
    expect(parsePairedDevicesFile(stored)).toEqual(stored);
  });

  it('drops a damaged name or date but keeps the credential', () => {
    expect(
      parsePairedDevicesFile([{ hash: HASH_A, name: 42, pairedAt: 'yesterday' }, HASH_B]),
    ).toEqual([{ hash: HASH_A }, { hash: HASH_B }]);
  });

  it('rejects a file whose credentials are not hashes', () => {
    expect(() => parsePairedDevicesFile({ hash: HASH_A })).toThrow();
    expect(() => parsePairedDevicesFile(['secret-token'])).toThrow();
    expect(() => parsePairedDevicesFile([{ name: 'Pixel' }])).toThrow();
  });
});

describe('deviceNameFromUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
      'iPhone · Safari',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      'Pixel 8 · Chrome',
    ],
    // Chrome's reduced user agent hides the model behind "K".
    [
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      'Android · Chrome',
    ],
    ['Mozilla/5.0 (Android 14; Mobile; rv:121.0) Gecko/121.0 Firefox/121.0', 'Android · Firefox'],
    ['okhttp/4.12.0', 'Android app'],
    [undefined, 'Phone'],
  ])('names %s as %s', (userAgent, expected) => {
    expect(deviceNameFromUserAgent(userAgent)).toBe(expected);
  });

  it('keeps control characters and long models out of the name', () => {
    const name = deviceNameFromUserAgent(
      `Mozilla/5.0 (Linux; Android 14; ${'X'.repeat(100)}\u0007) Chrome/1 Mobile Safari/1`,
    );
    expect(name).not.toContain('\u0007');
    expect(name.length).toBeLessThanOrEqual(60);
  });
});
