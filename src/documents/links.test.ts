import { describe, expect, it } from 'vitest';
import { headingSlug, resolveDocumentLink } from './links';

describe('resolveDocumentLink', () => {
  it('keeps web links external', () => {
    expect(resolveDocumentLink('https://example.com/x', 'docs/a.md')).toEqual({
      kind: 'external',
      url: 'https://example.com/x',
    });
    expect(resolveDocumentLink('HTTP://example.com', 'a.md')).toEqual({
      kind: 'external',
      url: 'HTTP://example.com',
    });
  });

  it('follows a link whose percent sign is not an escape, as written', () => {
    expect(resolveDocumentLink('100%.md', 'docs/a.md')).toEqual({
      kind: 'file',
      path: 'docs/100%.md',
    });
    expect(resolveDocumentLink('b.md#50%-off', 'a.md')).toEqual({
      kind: 'file',
      path: 'b.md',
      anchor: '50%-off',
    });
    expect(resolveDocumentLink('#100%', 'a.md')).toEqual({ kind: 'anchor', id: '100%' });
  });

  it('decodes the escapes beside a percent sign that is not one', () => {
    expect(resolveDocumentLink('my%20notes%20(100%).md', 'a.md')).toEqual({
      kind: 'file',
      path: 'my notes (100%).md',
    });
    expect(resolveDocumentLink('caf%C3%A9%20100%.md#d%C3%A9j%C3%A0%20vu', 'a.md')).toEqual({
      kind: 'file',
      path: 'café 100%.md',
      anchor: 'déjà vu',
    });
    expect(resolveDocumentLink('#50%-off%20sale', 'a.md')).toEqual({
      kind: 'anchor',
      id: '50%-off sale',
    });
    // A Latin-1 byte is no UTF-8: it stays as written, and the space beside it still decodes.
    expect(resolveDocumentLink('caf%E9%20menu.md', 'a.md')).toEqual({
      kind: 'file',
      path: 'caf%E9 menu.md',
    });
  });

  it('reads a backslash as a separator, as browsers do', () => {
    expect(resolveDocumentLink('img\\a.png', 'docs/a.md')).toEqual({
      kind: 'file',
      path: 'docs/img/a.png',
    });
  });

  it('resolves relative paths against the document folder', () => {
    expect(resolveDocumentLink('./b.md', 'docs/a.md')).toEqual({ kind: 'file', path: 'docs/b.md' });
    expect(resolveDocumentLink('../readme.md#plan', 'docs/a.md')).toEqual({
      kind: 'file',
      path: 'readme.md',
      anchor: 'plan',
    });
    expect(resolveDocumentLink('/adr/0001.md', 'docs/deep/a.md')).toEqual({
      kind: 'file',
      path: 'adr/0001.md',
    });
    expect(resolveDocumentLink('my%20notes.md', 'a.md')).toEqual({
      kind: 'file',
      path: 'my notes.md',
    });
  });

  it('treats a bare hash as an anchor in the same document', () => {
    expect(resolveDocumentLink('#the-plan', 'a.md')).toEqual({ kind: 'anchor', id: 'the-plan' });
  });

  it('refuses what it cannot follow', () => {
    expect(resolveDocumentLink('../../etc/passwd', 'docs/a.md')).toBeNull();
    expect(resolveDocumentLink('file:///etc/passwd', 'a.md')).toBeNull();
    expect(resolveDocumentLink('javascript:alert(1)', 'a.md')).toBeNull();
    // The app opens only web pages outside itself.
    expect(resolveDocumentLink('mailto:me@example.com', 'a.md')).toBeNull();
    expect(resolveDocumentLink('tel:+15550100', 'a.md')).toBeNull();
    expect(resolveDocumentLink('', 'a.md')).toBeNull();
    // Windows reads a backslash as a separator, so `..\\` must not climb out unseen.
    expect(resolveDocumentLink('..\\..\\secret.png', 'a.md')).toBeNull();
    expect(resolveDocumentLink('..%5C..%5Csecret.png', 'a.md')).toBeNull();
  });
});

describe('headingSlug', () => {
  it('matches the slugs Markdown anchors use', () => {
    expect(headingSlug('The Plan: Part 2!')).toBe('the-plan-part-2');
    expect(headingSlug('  Über uns ')).toBe('über-uns');
  });
});
