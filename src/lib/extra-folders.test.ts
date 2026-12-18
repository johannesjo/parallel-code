import { describe, expect, it } from 'vitest';
import {
  extraFolderArgs,
  extraFolderName,
  isSameOrInsideFolder,
  sanitizeExtraFolders,
  supportsExtraFolders,
} from './extra-folders';

describe('sanitizeExtraFolders', () => {
  it('keeps absolute paths once each, trimmed, in order', () => {
    expect(
      sanitizeExtraFolders([' /home/me/web ', '/home/me/api', '/home/me/web', 'C:\\code\\docs']),
    ).toEqual(['/home/me/web', '/home/me/api', 'C:\\code\\docs']);
  });

  it('drops relative paths, `..`, blanks, control characters and non-strings', () => {
    expect(
      sanitizeExtraFolders(['web', '../api', '/a/../b', '', '   ', '/a\nb', 42, null]),
    ).toBeUndefined();
  });

  it('is undefined for anything but a non-empty array', () => {
    expect(sanitizeExtraFolders(undefined)).toBeUndefined();
    expect(sanitizeExtraFolders('/home/me/web')).toBeUndefined();
    expect(sanitizeExtraFolders([])).toBeUndefined();
  });

  it('caps a corrupted list at 20 folders', () => {
    const many = Array.from({ length: 30 }, (_, i) => `/repo/${i}`);
    expect(sanitizeExtraFolders(many)).toHaveLength(20);
  });
});

describe('extraFolderArgs', () => {
  const folders = ['/home/me/web', '/home/me/api'];

  it('repeats --add-dir for Claude Code, Codex and Copilot, also when run by path', () => {
    const expected = ['--add-dir', '/home/me/web', '--add-dir', '/home/me/api'];
    expect(extraFolderArgs('claude', folders)).toEqual(expected);
    expect(extraFolderArgs('codex', folders)).toEqual(expected);
    expect(extraFolderArgs('copilot', folders)).toEqual(expected);
    expect(extraFolderArgs('/usr/local/bin/claude', folders)).toEqual(expected);
  });

  it('adds nothing for agents without a known flag, or without folders', () => {
    expect(extraFolderArgs('opencode', folders)).toEqual([]);
    expect(extraFolderArgs('agy', folders)).toEqual([]);
    expect(extraFolderArgs('claude', undefined)).toEqual([]);
    expect(extraFolderArgs('claude', [])).toEqual([]);
  });
});

describe('supportsExtraFolders', () => {
  it('is true only for agents with a known flag', () => {
    expect(supportsExtraFolders('claude')).toBe(true);
    expect(supportsExtraFolders('C:\\tools\\codex')).toBe(true);
    expect(supportsExtraFolders('opencode')).toBe(false);
    // The launch's Copilot folder check and Claude's CLAUDE.md switch match bare
    // names only; a renamed command would get folders without either.
    expect(supportsExtraFolders('C:\\tools\\copilot.cmd')).toBe(false);
  });
});

describe('extraFolderName', () => {
  it('is the last part of a POSIX or Windows path', () => {
    expect(extraFolderName('/home/me/web')).toBe('web');
    expect(extraFolderName('/home/me/web/')).toBe('web');
    expect(extraFolderName('C:\\code\\docs')).toBe('docs');
  });
});

describe('isSameOrInsideFolder', () => {
  it('is true for the folder itself or anything below it', () => {
    expect(isSameOrInsideFolder('/home/me/app', '/home/me/app')).toBe(true);
    expect(isSameOrInsideFolder('/home/me/app/', '/home/me/app')).toBe(true);
    expect(isSameOrInsideFolder('/home/me/app/web', '/home/me/app')).toBe(true);
    expect(isSameOrInsideFolder('C:\\code\\app\\web', 'C:\\code\\app')).toBe(true);
  });

  it('is false for siblings, even with a shared name prefix', () => {
    expect(isSameOrInsideFolder('/home/me/api', '/home/me/app')).toBe(false);
    expect(isSameOrInsideFolder('/home/me/app-web', '/home/me/app')).toBe(false);
    expect(isSameOrInsideFolder('/home/me', '/home/me/app')).toBe(false);
  });
});
