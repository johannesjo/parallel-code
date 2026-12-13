import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

function mount(
  selection: BlockRange | null = null,
  page = false,
  edit?: { onEditBlock: (index: number) => void },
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
          annotate={!!edit}
          onEditBlock={edit?.onEditBlock}
          selection={selection}
          onAction={() => {}}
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

describe('reading, before Edit is on', () => {
  it.each([false, true])('shows no handles or hover outline (HTML %s)', (page) => {
    const host = mount(null, page);
    expect(host.querySelectorAll('.docws-section-btn, .docws-passage-btn')).toHaveLength(0);
    expect(host.querySelector('.docws-content')?.classList.contains('docws-selectable')).toBe(
      false,
    );
    host
      .querySelector('[data-block-index="1"]')
      ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(toolbarOpen()).toBe(false);
  });

  it('offers the full actions on a selected passage', () => {
    mount({ start: 1, end: 1 });
    expect(toolbarOpen()).toBe(true);
    const kinds = [...document.querySelectorAll<HTMLElement>('.docws-block-action')].map(
      (b) => b.dataset.kind,
    );
    expect(kinds).toEqual(['proposals', 'note', 'question']);
  });
});

describe('with Edit on', () => {
  it.each([false, true])('offers Edit beside a hovered passage (HTML %s)', (page) => {
    const onEditBlock = vi.fn();
    const host = mount(null, page, { onEditBlock });
    host
      .querySelector('[data-block-index="1"]')
      ?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const kinds = [...document.querySelectorAll<HTMLElement>('.docws-block-action')].map(
      (b) => b.dataset.kind,
    );
    expect(kinds).toEqual(['note', 'edit']);
    document.querySelector<HTMLButtonElement>('[aria-label="Edit passage"]')?.click();
    expect(onEditBlock).toHaveBeenCalledWith(1);
  });
});

it('offers no Edit for a selection across blocks', () => {
  mount({ start: 0, end: 1 }, false, { onEditBlock: vi.fn() });
  expect(document.querySelector('[aria-label="Edit passage"]')).toBeNull();
  expect(document.querySelector('[aria-label="Add comment"]')).not.toBeNull();
});
