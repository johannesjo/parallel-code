import { describe, expect, it } from 'vitest';
import {
  isLocalFileAddress,
  normalizeBrowserUrl,
  parseBrowserBounds,
  parsePickedElement,
  formatElementReference,
} from './browser.js';

describe('browser boundaries', () => {
  it('accepts web URLs and shorthand local addresses', () => {
    expect(normalizeBrowserUrl(' localhost:5173/test ')).toBe('http://localhost:5173/test');
    expect(normalizeBrowserUrl('https://example.com')).toBe('https://example.com/');
    expect(normalizeBrowserUrl('127.0.0.1:3000')).toBe('http://127.0.0.1:3000/');
  });
  it('accepts local files as file URLs or pasted paths', () => {
    expect(normalizeBrowserUrl('file:///tmp/site/index.html')).toBe('file:///tmp/site/index.html');
    expect(normalizeBrowserUrl(' /tmp/my site/index.html ')).toBe(
      'file:///tmp/my%20site/index.html',
    );
    expect(normalizeBrowserUrl('C:\\work\\index.html')).toBe('file:///C:/work/index.html');
    expect(normalizeBrowserUrl('/tmp/a#1?b 50%.html')).toBe('file:///tmp/a%231%3Fb%2050%25.html');
    expect(isLocalFileAddress('/tmp/index.html')).toBe(true);
    expect(isLocalFileAddress('localhost:3000')).toBe(false);
    expect(isLocalFileAddress('javascript:alert(1)')).toBe(false);
  });
  it.each([
    // A network share would send the user's Windows credentials to its host.
    'file://attacker.example/share/index.html',
    '//attacker.example/share/index.html',
    'file:////attacker.example/share/index.html',
    '/\\\\attacker.example\\share\\index.html',
    'file:///\\\\attacker.example/share/index.html',
    'javascript:alert(1)',
    'data:text/html,hello',
    'https://user:pass@example.com',
    '',
    null,
  ])('rejects unsafe URL %s', (url) => {
    expect(() => normalizeBrowserUrl(url)).toThrow();
  });
  it('rejects malformed geometry instead of positioning a native view', () => {
    expect(parseBrowserBounds(null)).toBeNull();
    expect(parseBrowserBounds({ x: 10.4, y: 20, width: 300.6, height: 200 })).toEqual({
      x: 10,
      y: 20,
      width: 301,
      height: 200,
    });
    expect(() => parseBrowserBounds({ x: 0, y: 0, width: -1, height: Infinity })).toThrow();
  });
  it('bounds picker data and formats it as page context', () => {
    const element = parsePickedElement({
      selector: '#save',
      text: 'Save',
      html: '<button id="save">Save</button>',
    });
    const reference = formatElementReference('http://localhost:5173/', element);
    expect(reference).toContain('#save');
    expect(reference).toContain('http://localhost:5173/');
    expect(reference).toContain('page content');
    expect(() => parsePickedElement({ selector: 'x'.repeat(4097), text: '', html: '' })).toThrow();
    expect(() => parsePickedElement({ selector: {}, text: '', html: '' })).toThrow();
  });
});
