import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { HTML_PAGE_CSP, pageContentType, preparePage } from './page.js';

const prepared = (html: string | Buffer) => {
  const { body, charset } = preparePage(Buffer.isBuffer(html) ? html : Buffer.from(html));
  return { text: body.toString('latin1'), charset };
};
const POLICY_META = '<meta http-equiv="Content-Security-Policy"';

describe('preparing a viewed page', () => {
  it('adds the policy and bridge after the doctype, keeping standards mode', () => {
    const { text } = prepared('<!-- built --> <!DOCTYPE html>\n<html><body>x</body></html>');
    expect(text.startsWith(`<!-- built --> <!DOCTYPE html>${POLICY_META}`)).toBe(true);
    expect(text.endsWith('\n<html><body>x</body></html>')).toBe(true);
  });

  it('adds them at the start of a page without a doctype, after a byte order mark', () => {
    expect(prepared('<main id="app"></main>').text.startsWith(POLICY_META)).toBe(true);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<p>hi</p>')]);
    expect(prepared(bom).text.startsWith(`\xEF\xBB\xBF${POLICY_META}`)).toBe(true);
  });

  it('serves a page in the charset it declares, and UTF-8 otherwise', () => {
    expect(prepared('<meta charset="ISO-8859-1"><p>é</p>').charset).toBe('iso-8859-1');
    expect(
      prepared('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">')
        .charset,
    ).toBe('windows-1252');
    expect(prepared('<p>no charset</p>').charset).toBe('utf-8');
  });

  it('keeps every byte of the page, whatever its encoding', () => {
    const page = Buffer.from([0x3c, 0x70, 0x3e, 0xe9, 0xff, 0x00, 0x3c]);
    const { body } = preparePage(page);
    expect(body.subarray(body.length - page.length)).toEqual(page);
  });

  it('lets pages reach only their own origin', () => {
    expect(HTML_PAGE_CSP).toContain("default-src 'none'");
    expect(HTML_PAGE_CSP).toContain("connect-src 'self' data: blob:");
    expect(HTML_PAGE_CSP).toContain("form-action 'none'");
    expect(HTML_PAGE_CSP).not.toMatch(/https?:|\*|ws:/);
  });

  it('types only the files pages are built from', () => {
    expect(pageContentType('chart.PNG')).toBe('image/png');
    expect(pageContentType('app.mjs')).toBe('text/javascript');
    expect(pageContentType('data.json')).toBe('application/json');
    expect(pageContentType('regions.geojson')).toBe('application/geo+json');
    expect(pageContentType('model.glb')).toBe('model/gltf-binary');
    expect(pageContentType('id_rsa')).toBeUndefined();
    expect(pageContentType('app.sqlite')).toBeUndefined();
    expect(pageContentType('.css')).toBeUndefined();
  });
});

/** Runs the bridge against a stand-in for the frame's window. */
function runBridge() {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const timers: (() => void)[] = [];
  const sent: unknown[] = [];
  const page = prepared('<p>').text;
  const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  runInNewContext(script, {
    parent,
    addEventListener: (name: string, fn: (event: unknown) => void) =>
      listeners.set(name, [...(listeners.get(name) ?? []), fn]),
    setTimeout: (fn: () => void) => timers.push(fn),
  });
  const fire = (name: string, event: unknown) => listeners.get(name)?.forEach((fn) => fn(event));
  const flush = () => timers.splice(0).forEach((fn) => fn());
  return { fire, flush, sent, parent };
}

describe('the bridge in a viewed page', () => {
  it('passes Escape on to the app unless the page kept it', () => {
    const { fire, flush, sent } = runBridge();
    fire('keydown', { key: 'Escape', defaultPrevented: true, isComposing: false });
    fire('keydown', { key: 'a', defaultPrevented: false, isComposing: false });
    flush();
    expect(sent).toEqual([]);
    fire('keydown', { key: 'Escape', defaultPrevented: false, isComposing: false });
    flush();
    expect(sent).toEqual([{ pcPage: 'close' }]);
  });

  it('passes on what a page framed inside it says, but not what the app says', () => {
    const { fire, sent, parent } = runBridge();
    const sibling = {};
    fire('message', { source: sibling, data: { pcPage: 'close' } });
    fire('message', { source: sibling, data: { pcPage: 'blocked' } });
    fire('message', { source: sibling, data: { pcPage: 'noise' } });
    fire('message', { source: parent, data: { pcPage: 'close' } });
    expect(sent).toEqual([{ pcPage: 'close' }, { pcPage: 'blocked' }]);
  });

  it('tells the app once that the policy blocked something', () => {
    const { fire, sent } = runBridge();
    fire('securitypolicyviolation', {});
    fire('securitypolicyviolation', {});
    expect(sent).toEqual([{ pcPage: 'blocked' }]);
  });
});
