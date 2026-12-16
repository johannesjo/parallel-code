import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlockActionKind } from './BlockActions';
import { DocumentViewer } from './DocumentViewer';
import type { BlockRange, DocumentBlock } from './markdown-blocks';

const disposers: Array<() => void> = [];

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  vi.useRealTimers();
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

const block = (index: number, raw: string): DocumentBlock => ({
  index,
  type: 'paragraph',
  raw,
  html: `<p>${raw}</p>`,
  startLine: index * 2 + 1,
  endLine: index * 2 + 1,
});

const PAGE =
  '<h1 class="doc-block" data-block-index="0">Title</h1>' +
  '<ul><li class="doc-block" data-block-index="1">Item</li></ul>' +
  '<p class="doc-block" data-block-index="2">A paragraph long enough to wrap.</p>';

type OnAction = (kind: BlockActionKind, index: number, range?: BlockRange) => void;

/**
 * A page laid out as a browser would: a 1000px pane, the text column from
 * x=300, a list whose items start 40px in, and a three-line paragraph.
 */
function mount(paneLeft = 0) {
  const onAction = vi.fn<OnAction>();
  const host = document.createElement('div');
  host.className = 'docws-scroll';
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <DocumentViewer
          blocks={[block(0, 'Title'), block(1, 'Item'), block(2, 'A paragraph')]}
          renderKey="page"
          selectable
          onAction={onAction}
          page={{ html: PAGE, stylesheet: '' }}
        />
      ),
      host,
    ),
  );
  const at = (selector: string, rect: DOMRect) => {
    const el = host.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Missing ${selector}`);
    el.getBoundingClientRect = () => rect;
  };
  host.getBoundingClientRect = () => new DOMRect(paneLeft, 0, 1000 - paneLeft, 800);
  at('h1', new DOMRect(300, 100, 400, 40));
  at('ul', new DOMRect(300, 160, 400, 24));
  at('li', new DOMRect(340, 160, 360, 24));
  at('p', new DOMRect(300, 200, 400, 72));
  const bar = toolbar();
  if (!bar) throw new Error('Missing toolbar');
  bar.getBoundingClientRect = () => new DOMRect(0, 0, 150, 32);
  return { host, onAction };
}

const toolbar = () => document.querySelector<HTMLElement>('.docws-block-actions');
const isOpen = () => toolbar()?.classList.contains('is-open') === true;
const barBox = () => {
  const style = toolbar()?.style;
  const left = parseFloat(style?.left ?? '');
  const top = parseFloat(style?.top ?? '');
  return { left, right: left + 150, top, bottom: top + 32 };
};

function pointer(host: HTMLElement, selector: string, type: string, clientY = 0) {
  const el = selector ? host.querySelector(selector) : host.querySelector('.docws-content');
  el?.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY }));
}

describe("a page's Comment and Ask bar", () => {
  it('stands in the margin left of the hovered block, level with its top', () => {
    const { host } = mount();
    pointer(host, 'h1', 'mouseover', 110);
    expect(isOpen()).toBe(true);
    // Clear of the text column at x=300, close beside it.
    expect(barBox().right).toBeLessThanOrEqual(300);
    expect(barBox().right).toBeGreaterThan(280);
    expect(barBox().top).toBe(100);
  });

  it('keeps clear of a list item\u2019s bullet and centres on a line shorter than itself', () => {
    const { host } = mount();
    pointer(host, 'li', 'mouseover', 170);
    // The bullet stands left of the item's box, in the list's.
    expect(barBox().right).toBeLessThanOrEqual(300);
    // The item's line runs from 160 to 184: its middle, 172, is the bar's.
    expect(barBox().top).toBe(156);
  });

  it('stands above the block when the pane leaves no margin for it', () => {
    const { host } = mount(250);
    pointer(host, 'p', 'mouseover', 230);
    expect(barBox().bottom).toBeLessThanOrEqual(200);
    expect(barBox().left).toBeGreaterThanOrEqual(250);
  });

  it('stays while the pointer crosses the margin beside its block, from any of its lines', () => {
    const { host, onAction } = mount();
    pointer(host, 'p', 'mouseover', 260);
    // Off the paragraph's last line, into the margin, up towards the bar.
    pointer(host, '', 'mouseover', 260);
    pointer(host, '', 'mousemove', 215);
    vi.advanceTimersByTime(500);
    expect(isOpen()).toBe(true);
    toolbar()?.querySelector<HTMLElement>('[data-kind="ask"]')?.click();
    expect(onAction).toHaveBeenLastCalledWith('ask', 2, undefined);
  });

  it('stays under the pointer on the part of it that stands past a short block', () => {
    const { host } = mount();
    pointer(host, 'li', 'mouseover', 170);
    // The bar runs from 156 to 188, the item from 160 to 184.
    host.querySelector('.docws-content')?.dispatchEvent(new MouseEvent('mouseleave'));
    toolbar()?.dispatchEvent(new MouseEvent('mouseenter'));
    const button = toolbar()?.querySelector('[data-kind="ask"]');
    button?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientY: 186 }));
    button?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: 187 }));
    vi.advanceTimersByTime(500);
    expect(isOpen()).toBe(true);
  });

  it('goes once the pointer leaves the margin beside its block', () => {
    const { host } = mount();
    pointer(host, 'p', 'mouseover', 260);
    pointer(host, '', 'mouseover', 260);
    pointer(host, '', 'mousemove', 300);
    vi.advanceTimersByTime(500);
    expect(isOpen()).toBe(false);
  });

  it('goes when the pointer leaves its block for the space beside another', () => {
    const { host } = mount();
    pointer(host, 'p', 'mouseover', 230);
    pointer(host, '', 'mouseover', 120);
    vi.advanceTimersByTime(500);
    expect(isOpen()).toBe(false);
  });
});
