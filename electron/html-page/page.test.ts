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

/** What the bridge reads of a selection: the one thing the stand-in window lets a test change. */
interface FakeSelection {
  text: string;
  before: string;
  after: string;
  box: { left: number; top: number; width: number; height: number };
  /** Where the text column of the block the selection starts in begins. */
  blockLeft?: number;
}

/** Runs the bridge against a stand-in for the frame's window. */
function runBridge() {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const documentListeners = new Map<string, (() => void)[]>();
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const sent: unknown[] = [];
  let selected: FakeSelection | null = null;
  let frames: { contentWindow: unknown; getBoundingClientRect: () => object }[] = [];
  const page = prepared('<p>').text;
  const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  const parent = { postMessage: (message: unknown) => sent.push(message) };
  // The text the page has beside a selection or a hovered block.
  let context = { before: '', after: '' };
  // The range hands back the text before or after, whichever end was set last.
  const range = () => {
    let forward = false;
    return {
      selectNodeContents: () => undefined,
      setStart: () => (forward = true),
      setEnd: () => (forward = false),
      setStartAfter: () => (forward = true),
      setEndBefore: () => (forward = false),
      toString: () => (forward ? context.after : context.before),
    };
  };
  const element = {
    nodeType: 1,
    parentElement: null,
    getBoundingClientRect: () => ({ left: selected?.blockLeft ?? selected?.box.left }),
  };
  const selection = () =>
    selected && {
      isCollapsed: false,
      toString: () => selected?.text ?? '',
      getRangeAt: () => ({
        startContainer: element,
        startOffset: 0,
        endContainer: element,
        endOffset: 0,
        getBoundingClientRect: () => selected?.box,
      }),
    };
  const body = { nodeType: 1, parentElement: null, childNodes: [] };
  runInNewContext(script, {
    parent,
    addEventListener: (name: string, fn: (event: unknown) => void) =>
      listeners.set(name, [...(listeners.get(name) ?? []), fn]),
    document: {
      body,
      documentElement: {},
      addEventListener: (name: string, fn: () => void) =>
        documentListeners.set(name, [...(documentListeners.get(name) ?? []), fn]),
      createRange: range,
      querySelectorAll: () => frames,
    },
    getSelection: () => selection() ?? { isCollapsed: true },
    getComputedStyle: (el: { display?: string }) => ({ display: el.display ?? 'block' }),
    setTimeout: (fn: () => void) => {
      timers.set(nextTimer, fn);
      return nextTimer++;
    },
    clearTimeout: (id: number) => timers.delete(id),
  });
  const fire = (name: string, event: unknown) => listeners.get(name)?.forEach((fn) => fn(event));
  return {
    fire,
    flush: () => {
      const due = [...timers.values()];
      timers.clear();
      due.forEach((fn) => fn());
    },
    sent,
    parent,
    select: (next: FakeSelection | null) => {
      selected = next;
      context = next ?? context;
      documentListeners.get('selectionchange')?.forEach((fn) => fn());
    },
    /** Moves the pointer onto an element in the page, with this text beside it. */
    hoverOn: (target: object, beside = { before: '', after: '' }, clientY = 0) => {
      context = beside;
      fire('mouseover', { target, clientY });
    },
    body,
    frameAt: (win: object, left: number, top: number) => {
      frames = [{ contentWindow: win, getBoundingClientRect: () => ({ left, top }) }];
    },
  };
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

  const box = { left: 10, top: 20, width: 30, height: 12 };

  it('is plain script text that cannot end its own tag early', () => {
    const page = prepared('<p>').text;
    const script = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'));
    expect(script).not.toMatch(/`|\$\{|<\/script/i);
    expect(script).toContain('/\\s+/g');
  });

  it('reports a selection with the text around it, once it stops changing', () => {
    const { select, flush, sent } = runBridge();
    select({ text: 'Revenue grew', before: 'In 2025 ', after: ' by 12%', box });
    select({ text: 'Revenue grew', before: 'In 2025 ', after: ' by 12%', box });
    expect(sent).toEqual([]);
    flush();
    expect(sent).toEqual([
      { pcPage: 'selection', text: 'Revenue grew', before: 'In 2025', after: 'by 12%', rect: box },
    ]);
  });

  it('caps what it reports: 2000 characters of text and 80 of context', () => {
    const { select, flush, sent } = runBridge();
    select({ text: 'x'.repeat(5000), before: 'b'.repeat(500), after: 'a'.repeat(500), box });
    flush();
    const [message] = sent as { text: string; before: string; after: string }[];
    expect([message.text.length, message.before.length, message.after.length]).toEqual([
      2000, 80, 80,
    ]);
  });

  it('says once that the selection is gone, and nothing before there was one', () => {
    const { select, flush, sent } = runBridge();
    select(null);
    flush();
    expect(sent).toEqual([]);
    select({ text: 'Hello', before: '', after: '', box });
    flush();
    select(null);
    flush();
    select(null);
    flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ pcPage: 'selection', text: '' });
  });

  /** A block element of the page, holding text and an inline element with more. */
  function paragraph(parentElement: object, at = box) {
    const strong = {
      nodeType: 1,
      display: 'inline',
      childNodes: [{ nodeType: 3, nodeValue: 'grew' }],
    };
    const p = {
      nodeType: 1,
      parentElement,
      childNodes: [
        { nodeType: 3, nodeValue: 'Revenue\n  ' },
        strong,
        { nodeType: 3, nodeValue: ' 12%' },
        // A nested block is a block of its own, not this one's text.
        { nodeType: 1, display: 'block', childNodes: [{ nodeType: 3, nodeValue: 'Nested' }] },
      ],
      getBoundingClientRect: () => at,
    };
    Object.assign(strong, { parentElement: p });
    return { p, strong };
  }

  it('reports the block under the pointer once it rests there: its own text, the text beside it and its box', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    const { p, strong } = paragraph(body);
    hoverOn(strong, { before: 'In 2025', after: 'Costs held' });
    expect(sent).toEqual([]);
    flush();
    expect(sent).toEqual([
      {
        pcPage: 'hover',
        text: 'Revenue grew 12%',
        before: 'In 2025',
        after: 'Costs held',
        rect: box,
      },
    ]);
    // Moving within the same block says nothing new.
    hoverOn(p, { before: 'In 2025', after: 'Costs held' });
    flush();
    expect(sent).toHaveLength(1);
    fire('mouseout', { relatedTarget: null });
    flush();
    expect(sent[1]).toEqual({ pcPage: 'hover', text: '' });
    fire('mouseout', { relatedTarget: null });
    flush();
    expect(sent).toHaveLength(2);
  });

  it('says the pointer left the blocks over the page itself, or a block with no text of its own', () => {
    const { hoverOn, flush, sent, body } = runBridge();
    hoverOn(body);
    flush();
    expect(sent).toEqual([]);
    hoverOn(paragraph(body).p);
    flush();
    hoverOn({ nodeType: 1, parentElement: body, childNodes: [], getBoundingClientRect: () => box });
    flush();
    expect(sent.map((m) => (m as { text: string }).text)).toEqual(['Revenue grew 12%', '']);
  });

  it('keeps the block while the pointer crosses the margin level with it, and lets it go off that level', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    // The paragraph's box runs from 20 to 32.
    hoverOn(paragraph(body).p, undefined, 30);
    flush();
    hoverOn(body, undefined, 26);
    flush();
    expect(sent).toHaveLength(1);
    fire('mousemove', { target: body, clientY: 40 });
    flush();
    expect(sent[1]).toEqual({ pcPage: 'hover', text: '' });
  });

  it('moves to another block once the pointer rests on it, not while it passes over', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    const next = { left: 10, top: 40, width: 300, height: 12 };
    hoverOn(paragraph(body).p, undefined, 30);
    flush();
    const { strong } = paragraph(body, next);
    hoverOn(strong, undefined, 44);
    fire('mousemove', { target: strong, clientY: 46 });
    expect(sent).toHaveLength(1);
    flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ pcPage: 'hover', text: 'Revenue grew 12%', rect: next });
  });

  it('lets the block go once the pointer leaves the page, even level with it', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    hoverOn(paragraph(body).p, undefined, 30);
    flush();
    hoverOn(body, undefined, 26);
    flush();
    fire('mouseout', { relatedTarget: null });
    flush();
    expect(sent[sent.length - 1]).toEqual({ pcPage: 'hover', text: '' });
  });

  it('moves the bar with its block when the page scrolls under a pointer beside it', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    let at = box;
    const { p } = paragraph(body);
    p.getBoundingClientRect = () => at;
    hoverOn(p, undefined, 30);
    flush();
    hoverOn(body, undefined, 30);
    flush();
    at = { ...box, top: 25 };
    fire('scroll', {});
    flush();
    expect(sent).toHaveLength(2);
    expect((sent[1] as { rect: object }).rect).toEqual(at);
  });

  it("reports a list item from its list's edge, where the item's marker stands", () => {
    const { hoverOn, flush, sent, body } = runBridge();
    const list = { nodeType: 1, tagName: 'UL', parentElement: body, childNodes: [] };
    Object.assign(list, { getBoundingClientRect: () => ({ ...box, left: 0, width: 40 }) });
    const item = {
      nodeType: 1,
      tagName: 'LI',
      parentElement: list,
      childNodes: [{ nodeType: 3, nodeValue: 'Revenue' }],
      getBoundingClientRect: () => box,
    };
    hoverOn(item);
    flush();
    expect((sent[0] as { rect: object }).rect).toEqual({ left: 0, top: 20, width: 40, height: 12 });
  });

  it('reports a selection from the edge of the block it starts in, clear of the text before it', () => {
    const { select, flush, sent } = runBridge();
    const mid = { left: 80, top: 20, width: 30, height: 12 };
    select({ text: 'grew', before: 'Revenue', after: '12%', box: mid, blockLeft: 10 });
    flush();
    expect((sent[0] as { rect: object }).rect).toEqual({
      left: 10,
      top: 20,
      width: 100,
      height: 12,
    });
  });

  it('moves the bar with its block when the page scrolls', () => {
    const { fire, hoverOn, flush, sent, body } = runBridge();
    let at = box;
    const { p } = paragraph(body);
    p.getBoundingClientRect = () => at;
    hoverOn(p);
    flush();
    at = { ...box, top: 5 };
    fire('scroll', {});
    flush();
    expect(sent).toHaveLength(2);
    expect((sent[1] as { rect: object }).rect).toEqual(at);
  });

  it('passes on a selection made in a framed page, its box moved into this frame', () => {
    const { fire, frameAt, sent } = runBridge();
    const framed = {};
    frameAt(framed, 100, 200);
    fire('message', {
      source: framed,
      data: { pcPage: 'selection', text: 'Q1', before: 'a', after: 'b', rect: box },
    });
    expect(sent).toEqual([
      {
        pcPage: 'selection',
        text: 'Q1',
        before: 'a',
        after: 'b',
        rect: { left: 110, top: 220, width: 30, height: 12 },
      },
    ]);
    // A window that is no frame of this page is not passed on.
    fire('message', { source: {}, data: { pcPage: 'selection', text: 'x', rect: box } });
    expect(sent).toHaveLength(1);
  });
});
