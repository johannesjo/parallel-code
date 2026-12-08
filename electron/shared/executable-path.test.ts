import { describe, expect, it } from 'vitest';
import { isExecutablePath, runsWhenOpened } from './executable-path.js';

describe('isExecutablePath', () => {
  it('flags files the default app would run', () => {
    expect(isExecutablePath('/w/deploy.sh')).toBe(true);
    expect(isExecutablePath('/w/App.AppImage')).toBe(true);
    expect(isExecutablePath('/Applications/Foo.app/')).toBe(true);
  });

  it('passes documents and code', () => {
    expect(isExecutablePath('/w/README.md')).toBe(false);
    expect(isExecutablePath('/w/run.ts')).toBe(false);
  });
});

describe('runsWhenOpened', () => {
  it('also refuses scripts Windows would run when opened', () => {
    for (const file of ['C:\\w\\notes.js', 'C:\\w\\run.vbs', 'C:\\w\\setup.MSI', 'C:\\w\\a.pyw'])
      expect(runsWhenOpened(file, 'win32')).toBe(true);
    expect(runsWhenOpened('C:\\w\\README.md', 'win32')).toBe(false);
  });

  it('leaves code files to the default app elsewhere', () => {
    expect(runsWhenOpened('/w/notes.js', 'darwin')).toBe(false);
    expect(runsWhenOpened('/w/notes.js', 'linux')).toBe(false);
    expect(runsWhenOpened('/w/deploy.sh', 'linux')).toBe(true);
  });
});
