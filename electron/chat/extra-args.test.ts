import { describe, expect, it } from 'vitest';
import { sdkExtraArgs, skippedFlagsNote } from './extra-args.js';

describe('sdkExtraArgs', () => {
  it('turns a bare flag into a valueless entry', () => {
    expect(sdkExtraArgs(['--chrome'])).toEqual({ extraArgs: { chrome: null }, skipped: [] });
  });

  it('reads a value from the next word or after =', () => {
    expect(sdkExtraArgs(['--add-dir', '/tmp/x', '--name=demo', '--chrome']).extraArgs).toEqual({
      'add-dir': '/tmp/x',
      name: 'demo',
      chrome: null,
    });
  });

  it('keeps an empty list empty', () => {
    expect(sdkExtraArgs([])).toEqual({ extraArgs: {}, skipped: [] });
  });

  it('skips flags the SDK cannot pass or the chat sets itself, keeping the rest', () => {
    expect(
      sdkExtraArgs([
        '-c',
        '--model',
        'opus',
        '--permission-mode=bypassPermissions',
        '--chrome',
        '--add-dir',
        '/a',
        '--add-dir',
        '/b',
        'stray',
      ]),
    ).toEqual({
      extraArgs: { chrome: null, 'add-dir': '/a' },
      skipped: [
        '-c',
        '--model opus',
        '--permission-mode=bypassPermissions',
        '--add-dir /b',
        'stray',
      ],
    });
  });
});

describe('skippedFlagsNote', () => {
  it('names the skipped flags and where to change them, and says nothing otherwise', () => {
    expect(skippedFlagsNote([])).toBeUndefined();
    expect(skippedFlagsNote(['--model opus'])).toContain('--model opus');
    expect(skippedFlagsNote(['--model opus'])).toContain('Resume with flags…');
  });
});
