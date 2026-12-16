import { describe, expect, it } from 'vitest';
import { pcmBase64 } from './voice-api';

describe('pcmBase64', () => {
  it('writes samples as 16-bit little-endian PCM, clipped to full scale', () => {
    // Bytes 00 00, FF 7F, 01 80, 00 40: silence, full scale up and down, half.
    expect(pcmBase64(new Float32Array([0, 1, -1.5, 0.5]))).toBe('AAD/fwGAAEA=');
  });

  it('encodes a clip longer than one slice whole', () => {
    const clip = new Float32Array(40_000);
    expect(atob(pcmBase64(clip))).toHaveLength(80_000);
  });
});
