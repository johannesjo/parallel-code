import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageBlocks } from './PageBlocks';
import type { DocumentBlock } from './markdown-blocks';

const disposers: Array<() => void> = [];
/** Reports every observed element resized, as the browser does after layout; happy-dom never does. */
let resize: () => void = () => undefined;
/** Right edge and top, in window pixels, of each piece of text as the browser lays it out. */
let layout: Record<string, [right: number, top: number]> = {};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly targets: Element[] = [];
      constructor(callback: ResizeObserverCallback) {
        resize = () =>
          callback(
            this.targets.map((target) => ({ target }) as ResizeObserverEntry),
            this as unknown as ResizeObserver,
          );
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {
        this.targets.length = 0;
      }
    },
  );
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    const box = layout[this.startContainer.textContent ?? ''];
    const rects = box === undefined ? [] : [new DOMRect(100, box[1], box[0] - 100, 18)];
    return rects as unknown as DOMRectList;
  });
});

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const block = (index: number): DocumentBlock => ({
  index,
  type: 'paragraph',
  raw: '',
  html: '',
  startLine: index + 1,
  endLine: index + 1,
});

/**
 * A page whose blocks span a 1058px column from x=95, however short their
 * text, the first one from y=30, shown at `zoom`: the window measures the
 * column `zoom` times as wide as the page's own pixels. Returns where each
 * marker is asked to stand, in the page's own pixels.
 */
function mount(html: string, count: number, zoom = 1) {
  const host = document.createElement('div');
  document.body.append(host);
  const blocks = Array.from({ length: count }, (_, i) => block(i));
  disposers.push(
    render(
      () => (
        <PageBlocks
          html={html}
          blocks={blocks}
          pageKey="page"
          selected={null}
          hasMarker={() => true}
          blockMarker={(index) => <span class="docws-marker">{index + 1}</span>}
        />
      ),
      host,
    ),
  );
  const anchors = [...host.querySelectorAll<HTMLElement>('.docws-marker-anchor')];
  for (const anchor of anchors) {
    anchor.getBoundingClientRect = () => new DOMRect(95, 30, 1058 * zoom, 0);
    Object.defineProperty(anchor, 'offsetWidth', { value: 1058 });
  }
  resize();
  return anchors.map(placement);
}

function placement(anchor: HTMLElement) {
  const at = (name: string) => anchor.style.getPropertyValue(name);
  return { x: at('--docws-marker-x'), y: at('--docws-marker-y') };
}

describe('PageBlocks comment markers', () => {
  it('stand just past the block’s own text, not at the far edge of its box', () => {
    layout = { 'Comet Noodles': [230, 30], ' — hand-pulled': [430, 30], '1': [1150, 30] };
    const html =
      '<li class="doc-block" data-block-index="0"><b>Comet Noodles</b> — hand-pulled</li>';
    expect(mount(html, 1)).toEqual([{ x: '335px', y: '9px' }]);
  });

  // A marker as tall as a line, level with the first one, never reaches
  // into a longer line below it. The item's own marker is no part of the list.
  it('stand past the widest line of a list, level with its first line', () => {
    layout = {
      Noodles: [300, 30],
      'Fogberry Tea, served warm': [455, 48],
      Maps: [280, 66],
      '1': [1150, 30],
      '2': [1150, 30],
    };
    const html =
      '<ul class="doc-block" data-block-index="0">\n' +
      '<li class="doc-block" data-block-index="1">Noodles</li>\n' +
      '<li>Fogberry Tea, served warm</li>\n<li>Maps</li>\n</ul>';
    // The item's anchor comes first in the page: it is inside the list's first item.
    expect(mount(html, 2)).toEqual([
      { x: '205px', y: '9px' },
      { x: '360px', y: '9px' },
    ]);
  });

  it('stand past a picture wider than its caption', () => {
    layout = { 'A lantern': [200, 330] };
    const html =
      '<figure class="doc-block" data-block-index="0"><img src="x.png" alt="">' +
      '<figcaption>A lantern</figcaption></figure>';
    const img = HTMLImageElement.prototype;
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue(new DOMRect(95, 30, 605, 300));
    expect(mount(html, 1)).toEqual([{ x: '605px', y: '150px' }]);
  });

  it('measure in the page’s own pixels when the document is zoomed', () => {
    layout = { Short: [695, 30] };
    const html = '<li class="doc-block" data-block-index="0">Short</li>';
    expect(mount(html, 1, 1.5)).toEqual([{ x: '400px', y: '6px' }]);
  });

  it('follow the text when the block rewraps', () => {
    layout = { 'A long line': [900, 30] };
    const html = '<p class="doc-block" data-block-index="0">A long line</p>';
    expect(mount(html, 1)).toEqual([{ x: '805px', y: '9px' }]);
    layout = { 'A long line': [600, 50] };
    resize();
    const anchor = document.querySelector<HTMLElement>('.docws-marker-anchor');
    expect(anchor && placement(anchor)).toEqual({ x: '505px', y: '29px' });
    // Nothing left to measure: back to the block's top far corner.
    layout = {};
    resize();
    expect(anchor && placement(anchor)).toEqual({ x: '', y: '' });
  });
});
