import { describe, expect, it } from 'vitest';
import { abbreviateHomePath, folderName, joinFolderPath } from './path';

describe('abbreviateHomePath', () => {
  it('shortens macOS home paths', () => {
    expect(abbreviateHomePath('/Users/liang/projects/app')).toBe('~/projects/app');
  });

  it('shortens Linux home paths', () => {
    expect(abbreviateHomePath('/home/liang/projects/app')).toBe('~/projects/app');
  });

  it('shortens the home directory itself', () => {
    expect(abbreviateHomePath('/Users/liang')).toBe('~');
  });

  it('leaves non-home paths unchanged', () => {
    expect(abbreviateHomePath('/var/tmp/app')).toBe('/var/tmp/app');
  });
});

it('joins a folder and a relative file once', () => {
  expect(joinFolderPath('/repo/docs/', 'spec.md')).toBe('/repo/docs/spec.md');
  expect(joinFolderPath('C:\\notes\\', 'spec.md')).toBe('C:\\notes/spec.md');
});

it('names a project after the last folder of its path', () => {
  expect(folderName('/notes/design/')).toBe('design');
  expect(folderName('/')).toBe('/');
  expect(folderName('C:\\Users\\me\\design\\')).toBe('design');
  expect(folderName('\\\\server\\share\\notes')).toBe('notes');
});
