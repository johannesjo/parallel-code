import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentViewer, releasesSelection } from './DocumentViewer';
import type { DocumentBlock } from './markdown-blocks';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock('../lib/ipc', () => ({ invoke }));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.clearAllMocks();
  invoke.mockImplementation(() => Promise.resolve());
});

const blocks: DocumentBlock[] = [
  {
    index: 0,
    type: 'paragraph',
    raw: 'See [the guide](../guide/setup.md#install), [web](https://example.com) and [below](#end).\n',
    html: '<p>See <a href="../guide/setup.md#install">the guide</a>, <a href="https://example.com">web</a> and <a href="#end">below</a>.</p>',
    startLine: 1,
    endLine: 1,
  },
  {
    index: 1,
    type: 'heading',
    raw: '## End\n',
    html: '<h2>End</h2>',
    startLine: 3,
    endLine: 3,
    headingLevel: 2,
    headingText: 'End',
  },
];

function mount(onNavigate: (path: string, anchor?: string) => void) {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <DocumentViewer
          blocks={blocks}
          renderKey="t"
          documentPath="docs/notes/readme.md"
          onNavigate={onNavigate}
        />
      ),
      host,
    ),
  );
  return host;
}

function click(link: Element | null): boolean {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  link?.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('DocumentViewer links', () => {
  it('opens another file of the project inside the workspace', () => {
    const onNavigate = vi.fn();
    const host = mount(onNavigate);

    const prevented = click(host.querySelector('a[href="../guide/setup.md#install"]'));

    expect(prevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith('docs/guide/setup.md', 'install');
  });

  it('hands web links to the browser instead of the app window', () => {
    const host = mount(vi.fn());

    const prevented = click(host.querySelector('a[href="https://example.com"]'));

    expect(prevented).toBe(true);
    expect(invoke).toHaveBeenCalledWith('__shell_open_external', { url: 'https://example.com' });
  });

  it('scrolls to a heading for an in-page anchor', () => {
    const onNavigate = vi.fn();
    const host = mount(onNavigate);
    const heading = host.querySelector<HTMLElement>('h2');
    if (heading) heading.scrollIntoView = vi.fn();

    click(host.querySelector('a[href="#end"]'));

    expect(heading?.scrollIntoView).toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('DocumentViewer images', () => {
  it("loads an HTML page's relative image from the document's folder", async () => {
    invoke.mockImplementation((() => Promise.resolve('data:image/png;base64,QUJD')) as never);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={[]}
            renderKey="t"
            page={{ stylesheet: '', html: '<p><img src="img/chart.png" alt="Chart"></p>' }}
            documentPath="reports/q3.html"
            projectRoot="/home/me/notes"
          />
        ),
        host,
      ),
    );

    await vi.waitFor(() =>
      expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,QUJD'),
    );
    expect(invoke).toHaveBeenCalledWith('read_image_file', {
      filePath: '/home/me/notes/reports/img/chart.png',
    });
  });
});

describe('picking a passage', () => {
  function mountSelectable(
    onSelect: (s: unknown) => void,
    selection?: { start: number; end: number },
  ) {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={blocks}
            renderKey="t"
            selectable
            annotate
            selection={selection}
            onSelect={onSelect}
          />
        ),
        host,
      ),
    );
    return host;
  }

  function mouseUp(el: Element) {
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }

  it('picks nothing for a plain click, so reading and copying are left alone', () => {
    const onSelect = vi.fn();
    const host = mountSelectable(onSelect);

    mouseUp(host.querySelector('[data-block-index="1"]') as HTMLElement);

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps a picked passage when it is clicked again', () => {
    const onSelect = vi.fn();
    const host = mountSelectable(onSelect, { start: 1, end: 1 });

    mouseUp(host.querySelector('[data-block-index="1"]') as HTMLElement);

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('scopes a selection inside one paragraph without clearing text selected for copying', () => {
    const onSelect = vi.fn();
    const host = mountSelectable(onSelect);
    const paragraph = host.querySelector('[data-block-index="0"] p');
    if (!paragraph) throw new Error('No paragraph');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    mouseUp(paragraph);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ startBlock: 0, endBlock: 0 }));
    expect(window.getSelection()?.isCollapsed).toBe(false);
    window.getSelection()?.removeAllRanges();
  });

  it('picks the passage when the selection is extended from the keyboard', () => {
    const onSelect = vi.fn();
    const host = mountSelectable(onSelect);
    const paragraph = host.querySelector('[data-block-index="0"] p');
    if (!paragraph) throw new Error('No paragraph');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    paragraph.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }));
    expect(onSelect).not.toHaveBeenCalled();
    paragraph.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
    );

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ startBlock: 0, endBlock: 0 }));
    window.getSelection()?.removeAllRanges();
  });

  it('still picks the section from the § handle', () => {
    const onSelect = vi.fn();
    const host = mountSelectable(onSelect);

    host.querySelector<HTMLButtonElement>('.docws-section-btn')?.click();

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ startBlock: 1 }));
  });
});

describe('DocumentViewer passage controls', () => {
  function mountReader(
    page = false,
    html = '<p class="doc-block" data-block-index="0">Authored text</p><h2 class="doc-block" data-block-index="1">End</h2>',
  ) {
    const onAction = vi.fn();
    const onEditBlock = vi.fn();
    const [range, setRange] = createSignal<{ start: number; end: number } | null>(null);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={blocks}
            renderKey="reader"
            selectable
            annotate
            page={page ? { html, stylesheet: '' } : undefined}
            selection={range()}
            onSelect={(s) => setRange(s && { start: s.startBlock, end: s.endBlock })}
            onAction={onAction}
            onEditBlock={onEditBlock}
          />
        ),
        host,
      ),
    );
    return { host, onAction, onEditBlock };
  }

  it.each([false, true])(
    'leaves a plain prose click alone, then opens a comment from the margin (HTML %s)',
    async (page) => {
      const { host, onAction, onEditBlock } = mountReader(page);
      const block = host.querySelector('[data-block-index="0"]');
      for (const type of ['mouseover', 'mousedown', 'mouseup', 'click']) {
        block?.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onAction).not.toHaveBeenCalled();
      expect(onEditBlock).not.toHaveBeenCalled();
      expect(document.querySelector('.docws-block-actions.is-open.is-compact')).not.toBeNull();
      document.querySelector<HTMLButtonElement>('.docws-block-action[data-kind="note"]')?.click();
      expect(onAction).toHaveBeenCalledWith('note', 0, undefined);
    },
  );

  it.each([false, true])(
    'opens the passage toolbar from the gutter and tabs into it (HTML %s)',
    (page) => {
      const { host, onAction } = mountReader(page);
      const handle = host.querySelector<HTMLButtonElement>('.docws-passage-btn');
      handle?.focus();
      handle?.click();
      expect(host.querySelector('[data-block-index="0"].is-selected')).not.toBeNull();
      expect(
        document.querySelector('.docws-block-actions.is-open:not(.is-compact)'),
      ).not.toBeNull();
      expect(onAction).not.toHaveBeenCalled();
      handle?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
      expect(document.activeElement?.getAttribute('data-kind')).toBe('proposals');
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(document.activeElement).toBe(handle);
      // Tab past the last action resumes from the handle, not the end of the window.
      const last = [
        ...document.querySelectorAll<HTMLButtonElement>('.docws-block-actions.is-open button'),
      ].at(-1);
      last?.focus();
      const resumed = last?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
      expect(resumed).toBe(true);
      expect(document.activeElement).toBe(handle);
      document.querySelector<HTMLButtonElement>('[data-kind="question"]')?.click();
      expect(onAction).toHaveBeenCalledWith('question', 0, { start: 0, end: 0 });
    },
  );

  it.each(['footer', 'nav', 'address'])(
    'gives an HTML %s of inline content a margin handle like a paragraph',
    (tag) => {
      const { host } = mountReader(
        true,
        `<${tag} class="doc-block" data-block-index="0">Contact <a href="mailto:x@example.com">us</a></${tag}>`,
      );
      const block = host.querySelector<HTMLElement>('[data-block-index="0"]');
      expect(block?.querySelector('.docws-passage-btn')).not.toBeNull();
      expect(block?.hasAttribute('tabindex')).toBe(false);
    },
  );

  it.each([
    ['ul', '<li><a href="other.html">Other</a></li>'],
    ['ol', '<li><button type="button">Action</button></li>'],
    ['table', '<tbody><tr><td>Cell</td></tr></tbody>'],
    ['dl', '<dt>Term</dt><dd>Definition</dd>'],
    ['img', ''],
  ])('opens and returns from passage actions on a standalone HTML %s', (tag, content) => {
    const attrs = 'class="doc-block" data-block-index="0"';
    const markup =
      tag === 'img' ? `<img ${attrs} alt="Diagram">` : `<${tag} ${attrs}>${content}</${tag}>`;
    const { host, onAction } = mountReader(true, markup);
    const block = host.querySelector<HTMLElement>('[data-block-index="0"]');
    expect(block?.tabIndex).toBe(0);
    expect(block?.querySelector('.docws-passage-btn')).toBeNull();
    const key = (el: Element | null | undefined, value: string, shiftKey = false) =>
      el?.dispatchEvent(
        new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }),
      );
    const authoredControl = block?.querySelector('a, button');
    if (authoredControl) {
      expect(key(authoredControl, 'Enter')).toBe(true);
      expect(block?.classList.contains('is-selected')).toBe(false);
    }
    block?.focus();
    key(block, 'Enter');
    expect(block?.classList.contains('is-selected')).toBe(true);
    key(block, 'Tab');
    expect(document.activeElement?.getAttribute('data-kind')).toBe('proposals');
    key(document.activeElement, 'Tab', true);
    expect(document.activeElement).toBe(block);
    document.querySelector<HTMLButtonElement>('[data-kind="question"]')?.click();
    expect(onAction).toHaveBeenCalledWith('question', 0, { start: 0, end: 0 });
  });

  it.each(['mouseup', 'keyup'])(
    'anchors a backwards selection at its visible end on %s',
    (type) => {
      const { host, onAction } = mountReader();
      const first = host.querySelector<HTMLElement>('[data-block-index="0"]');
      const last = host.querySelector<HTMLElement>('[data-block-index="1"]');
      const top = first?.querySelector('p')?.firstChild;
      const bottom = last?.querySelector('h2')?.firstChild;
      if (!first || !last || !top || !bottom) throw new Error('Missing document text');
      vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 120, 400, 40));
      vi.spyOn(last, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 9000, 400, 40));
      const native = window.getSelection();
      native?.setBaseAndExtent(bottom, 1, top, 1);
      first.dispatchEvent(
        type === 'mouseup'
          ? new MouseEvent('mouseup', { bubbles: true })
          : new KeyboardEvent('keyup', { key: 'ArrowUp', shiftKey: true, bubbles: true }),
      );
      expect(
        document.querySelector('.docws-block-actions.is-open:not(.is-compact)'),
      ).not.toBeNull();
      expect(native?.isCollapsed).toBe(false);
      document.querySelector<HTMLButtonElement>('[data-kind="proposals"]')?.click();
      expect(onAction).toHaveBeenCalledWith('proposals', 0, { start: 0, end: 1 });
      native?.removeAllRanges();
    },
  );

  it('edits on the second press without selecting a word, and leaves interactive elements alone', () => {
    const { host, onAction, onEditBlock } = mountReader();
    for (const selector of ['a[href]', '.docws-section-btn', '.docws-passage-btn', 'h2']) {
      const second = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 2 });
      host.querySelector(selector)?.dispatchEvent(second);
      expect(second.defaultPrevented).toBe(selector === 'h2');
    }
    expect(onEditBlock).toHaveBeenCalledExactlyOnceWith(1);
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe('releasesSelection', () => {
  it('lets the passage go for a click on the backdrop', () => {
    const backdrop = document.createElement('div');
    document.body.append(backdrop);

    expect(releasesSelection(backdrop)).toBe(true);
  });

  it('holds on for a click on a block or on one of its controls', () => {
    const host = document.createElement('div');
    host.innerHTML =
      '<div data-block-index="0"><p>Prose</p><button type="button">Task</button></div>';
    document.body.append(host);

    expect(releasesSelection(host.querySelector('p'))).toBe(false);
    expect(releasesSelection(host.querySelector('button'))).toBe(false);
    expect(releasesSelection(host.querySelector('[data-block-index]'))).toBe(false);
  });

  it('holds on when a drag merely ended out in the margin', () => {
    const backdrop = document.createElement('div');
    backdrop.textContent = 'margin';
    document.body.append(backdrop);
    const range = document.createRange();
    range.selectNodeContents(backdrop);
    const native = window.getSelection();
    native?.removeAllRanges();
    native?.addRange(range);

    expect(releasesSelection(backdrop)).toBe(false);

    native?.removeAllRanges();
  });

  it('holds on when there is no element under the pointer', () => {
    expect(releasesSelection(null)).toBe(false);
  });
});

describe('choosing which changes land', () => {
  function mountWithHunks(args: {
    onToggleHunk?: (id: number) => void;
    declined?: (index: number) => boolean;
    accepted?: () => boolean;
    stacked?: boolean;
    onSelect?: (s: unknown) => void;
  }) {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={blocks}
            renderKey="t"
            selectable
            annotate
            onSelect={args.onSelect}
            changes={['changed', 'same']}
            hunkLeads={(i) =>
              i === 0
                ? [
                    {
                      id: 7,
                      accepted: args.accepted ? args.accepted() : true,
                      label: 'Include this rewrite',
                    },
                    ...(args.stacked
                      ? [{ id: 8, accepted: true, label: 'Include this removal: “Gone.”' }]
                      : []),
                  ]
                : []
            }
            onToggleHunk={args.onToggleHunk}
            declined={args.declined}
          />
        ),
        host,
      ),
    );
    return host;
  }

  it('offers one toggle on the block that leads the change', () => {
    const host = mountWithHunks({});

    const toggles = host.querySelectorAll<HTMLInputElement>('.docws-hunk-toggle input');
    expect(toggles).toHaveLength(1);
    expect(toggles[0].checked).toBe(true);
    expect(toggles[0].getAttribute('aria-label')).toBe('Include this rewrite');
    expect(toggles[0].closest('[data-block-index]')?.getAttribute('data-block-index')).toBe('0');
  });

  // The gutter costs the prose 28px; a column showing no toggles keeps it.
  it('opens the toggle gutter only for a column that has toggles', () => {
    expect(mountWithHunks({}).querySelector('.docws-hunk-gutter')).not.toBeNull();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentViewer blocks={blocks} renderKey="t" />, host));
    expect(host.querySelector('.docws-hunk-gutter')).toBeNull();
  });

  // Two removals can meet on one block; each still needs its own toggle.
  it('stacks every change that lands on the same block', () => {
    const host = mountWithHunks({ stacked: true });

    const labels = [...host.querySelectorAll('.docws-hunk-toggle input')].map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Include this rewrite', 'Include this removal: “Gone.”']);
  });

  it('reports the change the reader declined', () => {
    const onToggleHunk = vi.fn();
    const host = mountWithHunks({ onToggleHunk });

    const toggle = host.querySelector<HTMLInputElement>('.docws-hunk-toggle input');
    if (!toggle) throw new Error('no toggle rendered');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));

    expect(onToggleHunk).toHaveBeenCalledWith(7);
  });

  it('marks a declined block as not landing, and leaves the others alone', () => {
    const host = mountWithHunks({ accepted: () => false, declined: (i) => i === 0 });

    expect(host.querySelector<HTMLInputElement>('.docws-hunk-toggle input')?.checked).toBe(false);
    expect(host.querySelector('[data-block-index="0"]')?.classList.contains('is-declined')).toBe(
      true,
    );
    expect(host.querySelector('[data-block-index="1"]')?.classList.contains('is-declined')).toBe(
      false,
    );
  });

  // The compare view drives these from a signal; nothing else pins that the
  // checkbox and the dimming follow it rather than freezing at first render.
  it("follows the reader's choice without re-creating the checkbox", () => {
    const [kept, setKept] = createSignal(true);
    const host = mountWithHunks({ accepted: kept, declined: () => !kept() });
    const before = host.querySelector('.docws-hunk-toggle input');

    setKept(false);

    expect(host.querySelector<HTMLInputElement>('.docws-hunk-toggle input')?.checked).toBe(false);
    expect(host.querySelector('[data-block-index="0"]')?.classList.contains('is-declined')).toBe(
      true,
    );
    // Same element: a recreated checkbox would drop keyboard focus on toggle.
    expect(host.querySelector('.docws-hunk-toggle input')).toBe(before);

    setKept(true);
    expect(host.querySelector<HTMLInputElement>('.docws-hunk-toggle input')?.checked).toBe(true);
  });

  it('does not pick the passage when the toggle is clicked', () => {
    const onSelect = vi.fn();
    const host = mountWithHunks({ onSelect });

    host
      .querySelector('.docws-hunk-toggle input')
      ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    expect(onSelect).not.toHaveBeenCalled();
  });
});
