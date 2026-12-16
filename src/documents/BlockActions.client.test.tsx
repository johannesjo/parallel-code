import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentViewer } from './DocumentViewer';
import type { DocumentBlock } from './markdown-blocks';

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

const blocks: DocumentBlock[] = [
  {
    index: 0,
    type: 'heading',
    raw: '# Title\n',
    html: '<h1>Title</h1>',
    startLine: 1,
    endLine: 1,
    headingLevel: 1,
    headingText: 'Title',
  },
  {
    index: 1,
    type: 'paragraph',
    raw: 'Body text.\n',
    html: '<p>Body text.</p>',
    startLine: 3,
    endLine: 3,
  },
];

function mount(extra: { selectable?: boolean; selection?: { start: number; end: number } } = {}) {
  const onAction = vi.fn();
  const onSelect = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <DocumentViewer
          blocks={blocks}
          renderKey="t"
          selectable={extra.selectable ?? true}
          selection={extra.selection}
          onSelect={onSelect}
          onAction={onAction}
        />
      ),
      host,
    ),
  );
  return { host, onAction, onSelect };
}

const toolbar = () => document.querySelector<HTMLElement>('.docws-block-actions');
const isOpen = () => toolbar()?.classList.contains('is-open') === true;
const button = (label: string) =>
  toolbar()?.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

describe('passage actions', () => {
  it('stays away until a passage is selected, floating over the window', () => {
    const { host } = mount();
    // Not in the block: a page element clipping its overflow could hide it there.
    expect(host.querySelector('.docws-block-actions')).toBeNull();
    expect(document.body.contains(toolbar())).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it('offers Comment and Ask on the selected passage, side by side and unhighlighted', () => {
    mount({ selection: { start: 0, end: 1 } });
    expect(isOpen()).toBe(true);
    expect(toolbar()?.style.top).toMatch(/px$/);
    const labels = Array.from(toolbar()?.querySelectorAll('button') ?? []).map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toEqual(['Comment', 'Ask']);
  });

  it('comments on the selected passage', () => {
    const { onAction, onSelect } = mount({ selection: { start: 0, end: 1 } });
    button('Add comment')?.click();
    expect(onAction).toHaveBeenCalledExactlyOnceWith('note', 1, { start: 0, end: 1 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('asks about the selected passage', () => {
    const { onAction } = mount({ selection: { start: 1, end: 1 } });
    button('Ask the agent')?.click();
    expect(onAction).toHaveBeenCalledExactlyOnceWith('ask', 1, { start: 1, end: 1 });
  });

  it('names the keys that do the same', () => {
    mount({ selection: { start: 1, end: 1 } });
    expect(button('Add comment')?.getAttribute('aria-keyshortcuts')).toBe('C');
    expect(button('Ask the agent')?.getAttribute('aria-keyshortcuts')).toBe('A');
  });

  it('shows no toolbar when the viewer is not selectable', () => {
    mount({ selectable: false });
    expect(toolbar()).toBeNull();
  });
});

it('keeps the measured toolbar inside the pane and off wrapped lines at either edge', () => {
  const { host } = mount({ selection: { start: 0, end: 0 } });
  host.classList.add('docws-scroll');
  const anchor = host.querySelector<HTMLElement>('[data-block-index="0"]');
  const bar = toolbar();
  if (!anchor || !bar) throw new Error('Missing toolbar');
  host.getBoundingClientRect = () => new DOMRect(80, 60, 420, 400);
  bar.getBoundingClientRect = () => new DOMRect(0, 0, 175, 37);
  anchor.getBoundingClientRect = () => new DOMRect(85, 67, 6, 62);
  window.dispatchEvent(new Event('resize'));
  expect(parseFloat(bar.style.left)).toBeGreaterThanOrEqual(80);
  expect(parseFloat(bar.style.top)).toBeGreaterThanOrEqual(129);
  anchor.getBoundingClientRect = () => new DOMRect(464, 390, 58, 60);
  window.dispatchEvent(new Event('resize'));
  expect(parseFloat(bar.style.left) + 175).toBeLessThanOrEqual(500);
  expect(parseFloat(bar.style.top) + 37).toBeLessThanOrEqual(390);
});

it.each([0, 1])('counts the trailing block only when text is selected (offset %i)', (offset) => {
  const { host, onSelect } = mount();
  const first = host.querySelector('h1')?.firstChild;
  const last = host.querySelector('p')?.firstChild;
  if (!first || !last) throw new Error('Missing text');
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, offset);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  host.querySelector('h1')?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  window.getSelection()?.removeAllRanges();
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({ startBlock: 0, endBlock: offset }),
  );
});
