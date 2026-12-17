import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BlockActionKind } from './BlockActions';
import { DocumentViewer } from './DocumentViewer';
import type { BlockRange, DocumentBlock } from './markdown-blocks';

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

type OnAction = (kind: BlockActionKind, index: number, range?: BlockRange) => void;

function mount(
  selection: BlockRange | null = null,
  page = false,
  onAction: OnAction = () => {},
): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <DocumentViewer
          blocks={blocks}
          renderKey="read"
          selectable
          selection={selection}
          onAction={onAction}
          page={
            page
              ? {
                  html: '<h1 class="doc-block" data-block-index="0">Title</h1><p class="doc-block" data-block-index="1">Body text.</p>',
                  stylesheet: '',
                }
              : null
          }
        />
      ),
      host,
    ),
  );
  return host;
}

const toolbarOpen = () =>
  document.querySelector('.docws-block-actions')?.classList.contains('is-open') === true;

const hover = (host: HTMLElement, index: number, init: MouseEventInit = {}) =>
  host
    .querySelector(`[data-block-index="${index}"]`)
    ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...init }));

const toolbar = () => document.querySelector<HTMLElement>('.docws-block-actions');

describe('reading', () => {
  it.each([false, true])('shows no section or passage handles (HTML %s)', (page) => {
    const host = mount(null, page);
    expect(host.querySelectorAll('.docws-section-btn, .docws-passage-btn')).toHaveLength(0);
  });

  // Markdown opens in the editor, whose own bar follows the pointer; this view is for tours.
  it('offers nothing on the Markdown block under the pointer', () => {
    hover(mount(null, false), 1);
    expect(toolbarOpen()).toBe(false);
  });

  it('offers Comment and Ask on the block of an HTML page under the pointer', () => {
    const onAction = vi.fn<OnAction>();
    const host = mount(null, true, onAction);
    hover(host, 1);
    expect(toolbarOpen()).toBe(true);
    toolbar()?.querySelector<HTMLElement>('[data-kind="note"]')?.click();
    expect(onAction).toHaveBeenLastCalledWith('note', 1, undefined);
    hover(host, 0);
    toolbar()?.querySelector<HTMLElement>('[data-kind="ask"]')?.click();
    expect(onAction).toHaveBeenLastCalledWith('ask', 0, undefined);
  });

  it('keeps the bar while the pointer crosses onto it, and lets it go after', () => {
    vi.useFakeTimers();
    try {
      const host = mount(null, true);
      hover(host, 1);
      host.firstElementChild?.dispatchEvent(new MouseEvent('mouseleave'));
      toolbar()?.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(500);
      expect(toolbarOpen()).toBe(true);
      toolbar()?.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(500);
      expect(toolbarOpen()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a drag to the selection it makes', () => {
    hover(mount(null, true), 1, { buttons: 1 });
    expect(toolbarOpen()).toBe(false);
  });

  it('keeps a selection\u2019s bar on the selection while another block is under the pointer', () => {
    const onAction = vi.fn<OnAction>();
    hover(mount({ start: 1, end: 1 }, true, onAction), 0);
    toolbar()?.querySelector<HTMLElement>('[data-kind="ask"]')?.click();
    expect(onAction).toHaveBeenLastCalledWith('ask', 1, { start: 1, end: 1 });
  });

  it.each([false, true])('offers Comment and Ask on a selected passage (HTML %s)', (page) => {
    mount({ start: 1, end: 1 }, page);
    expect(toolbarOpen()).toBe(true);
    const kinds = [...document.querySelectorAll<HTMLElement>('.docws-block-action')].map(
      (b) => b.dataset.kind,
    );
    expect(kinds).toEqual(['note', 'ask']);
    expect(document.querySelector('[aria-label="Edit passage"]')).toBeNull();
  });
});
