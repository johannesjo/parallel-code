import { describe, expect, it } from 'vitest';
import { isExecutablePath } from './executable-path.js';

const PLATFORMS = ['darwin', 'linux', 'win32'] as const;

describe('isExecutablePath', () => {
  it.each(PLATFORMS)('flags files the default app would run on %s', (platform) => {
    expect(isExecutablePath('/w/deploy.sh', platform)).toBe(true);
    expect(isExecutablePath('/w/App.AppImage', platform)).toBe(true);
    expect(isExecutablePath('/Applications/Foo.app/', platform)).toBe(true);
    expect(isExecutablePath('/w/run.tool', platform)).toBe(true);
    expect(isExecutablePath('C:\\w\\setup.msi', platform)).toBe(true);
  });

  it('flags what Windows Script Host, mshta and shortcuts would run', () => {
    for (const name of ['a.vbs', 'a.wsf', 'a.hta', 'a.scr', 'a.lnk', 'a.url', 'a.cpl']) {
      expect(isExecutablePath(`C:\\w\\${name}`, 'win32')).toBe(true);
    }
  });

  it('flags source files only where opening them runs them', () => {
    expect(isExecutablePath('C:\\w\\setup.js', 'win32')).toBe(true);
    expect(isExecutablePath('/w/setup.js', 'darwin')).toBe(false);
    expect(isExecutablePath('/w/setup.js', 'linux')).toBe(false);
    // The Python launchers of Windows and macOS run a script they open.
    expect(isExecutablePath('C:\\w\\cleanup.py', 'win32')).toBe(true);
    expect(isExecutablePath('/w/cleanup.py', 'darwin')).toBe(true);
    expect(isExecutablePath('/w/cleanup.py', 'linux')).toBe(false);
    // A config named after a domain is a program to Windows.
    expect(isExecutablePath('C:\\w\\example.com', 'win32')).toBe(true);
    expect(isExecutablePath('/w/example.com', 'linux')).toBe(false);
  });

  it('flags installers, packs and add-ins that run code once opened', () => {
    for (const platform of PLATFORMS)
      for (const name of ['a.vsix', 'a.diagcab', 'a.jnlp', 'a.chm', 'a.xll'])
        expect(isExecutablePath(`/w/${name}`, platform)).toBe(true);
    for (const name of ['a.appinstaller', 'a.wsb', 'a.rdp', 'a.theme', 'a.searchconnector-ms']) {
      expect(isExecutablePath(`C:\\w\\${name}`, 'win32')).toBe(true);
      // Text a developer may read anywhere else.
      expect(isExecutablePath(`/w/${name}`, 'linux')).toBe(false);
    }
    expect(isExecutablePath('C:\\w\\cache.pyc', 'win32')).toBe(true);
    expect(isExecutablePath('/w/cache.pyc', 'linux')).toBe(false);
  });

  it('ignores case and the trailing dots and spaces Windows drops', () => {
    expect(isExecutablePath('C:\\w\\SETUP.JS', 'win32')).toBe(true);
    expect(isExecutablePath('C:\\w\\setup.js.', 'win32')).toBe(true);
    expect(isExecutablePath('C:\\w\\setup.vbs . ', 'win32')).toBe(true);
    expect(isExecutablePath('C:\\w\\Foo.app\\', 'win32')).toBe(true);
  });

  it.each(PLATFORMS)('passes documents and code on %s', (platform) => {
    expect(isExecutablePath('/w/README.md', platform)).toBe(false);
    expect(isExecutablePath('/w/run.ts', platform)).toBe(false);
    expect(isExecutablePath('/w/.bashrc', platform)).toBe(false);
    expect(isExecutablePath('/w/Makefile', platform)).toBe(false);
    expect(isExecutablePath('/w/archive.tar.gz', platform)).toBe(false);
  });

  it('also refuses scripts Windows would run when opened', () => {
    for (const file of ['C:\\w\\notes.js', 'C:\\w\\run.vbs', 'C:\\w\\setup.MSI', 'C:\\w\\a.pyw'])
      expect(isExecutablePath(file, 'win32')).toBe(true);
    expect(isExecutablePath('C:\\w\\README.md', 'win32')).toBe(false);
  });
});
