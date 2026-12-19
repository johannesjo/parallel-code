import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentViewer } from './DocumentViewer';
import type { DocumentBlock } from './markdown-blocks';
import { onPressOutside } from './press';

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

const blocks: DocumentBlock[] = [
  {
    index: 0,
    type: 'paragraph',
    raw: 'Body text.\n',
    html: '<p>Body text.</p>',
    startLine: 1,
    endLine: 1,
  },
];

describe('the floating passage toolbar', () => {
  it('hides its floating toolbar when the panel becomes invisible', () => {
    const [visible, setVisible] = createSignal(true);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={blocks}
            renderKey="visibility"
            selectable
            selection={{ start: 0, end: 0 }}
            onAction={() => {}}
            floatingUiVisible={visible()}
          />
        ),
        host,
      ),
    );
    const toolbar = document.querySelector<HTMLElement>('.docws-block-actions');
    expect(toolbar?.classList.contains('is-open')).toBe(true);
    setVisible(false);
    expect(toolbar?.classList.contains('is-open')).toBe(false);
    expect(toolbar?.inert).toBe(true);
  });

  it('stays on the open comment\u2019s passage, and acts on it', () => {
    const onAction = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <DocumentViewer
            blocks={blocks}
            renderKey="t"
            selectable
            composerOpen
            selection={{ start: 0, end: 0 }}
            onAction={onAction}
          />
        ),
        host,
      ),
    );
    const toolbar = document.querySelector<HTMLElement>('.docws-block-actions');
    expect(toolbar?.classList.contains('is-open')).toBe(true);
    toolbar?.querySelector<HTMLElement>('[data-kind="ask"]')?.click();
    expect(onAction).toHaveBeenCalledWith('ask', 0, { start: 0, end: 0 });
  });

  it('switches the open comment’s mode without the press closing it', () => {
    const leave = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(() => {
        onPressOutside(() => undefined, leave);
        return (
          <DocumentViewer
            blocks={blocks}
            renderKey="t"
            selectable
            composerOpen
            selection={{ start: 0, end: 0 }}
            onAction={() => undefined}
          />
        );
      }, host),
    );
    const ask = document.querySelector<HTMLElement>('.docws-block-actions [data-kind="ask"]');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });

    ask?.dispatchEvent(press);

    expect(leave).not.toHaveBeenCalled();
    // The selection stays in the prose rather than moving to the button.
    expect(press.defaultPrevented).toBe(true);
  });
});
