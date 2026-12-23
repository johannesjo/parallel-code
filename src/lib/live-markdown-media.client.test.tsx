import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasEditor, type CanvasEditor } from './live-markdown';
import { liveMedia, type ImageResolver } from './live-markdown-media';
import { editTables } from './live-markdown-table';

const warn = vi.hoisted(() => vi.fn());
vi.mock('./log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./log')>()),
  warn,
}));

// The real renderer loads Mermaid; here a drawn diagram is just marked as drawn.
vi.mock('./mermaid', () => ({
  renderMermaidIn: (container: HTMLElement) => {
    container.querySelectorAll('.mermaid-block').forEach((el) => {
      el.classList.add('mermaid-rendered');
    });
  },
}));

let editor: CanvasEditor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

function mount(source: string, resolve?: ImageResolver): { root: HTMLElement; view: EditorView } {
  const root = document.createElement('div');
  document.body.append(root);
  editor = createCanvasEditor({
    root,
    defaultValue: source,
    placeholder: '',
    ariaLabel: 'Doc',
    onChange: () => {},
    onSelection: () => {},
    extensions: [liveMedia(resolve)],
  });
  const dom = root.querySelector<HTMLElement>('.cm-editor');
  const view = dom && EditorView.findFromDOM(dom);
  if (!view) throw new Error('no editor view');
  return { root, view };
}

const IMAGE = 'Intro\n\n![A cat](https://example.test/cat.png)\n\nOutro';
const DIAGRAM = 'Intro\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nOutro';

describe('live markdown images', () => {
  it('shows an image as a block while the cursor is elsewhere', () => {
    const { root, view } = mount(IMAGE);
    view.dispatch({ selection: { anchor: 0 } });
    const img = root.querySelector('.cm-md-image-widget img');
    expect(img?.getAttribute('src')).toBe('https://example.test/cat.png');
    expect(img?.getAttribute('alt')).toBe('A cat');
    expect(root.querySelector('.cm-content')?.textContent).not.toContain('![A cat]');
  });

  it('logs a local image that cannot be read and leaves it broken', async () => {
    const { root, view } = mount('Intro\n\n![Plan](images/plan.png)\n\nOutro', () =>
      Promise.reject(new Error('ENOENT: no such file')),
    );
    view.dispatch({ selection: { anchor: 0 } });
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'documents',
        'Could not load image images/plan.png: ENOENT: no such file',
      ),
    );
    expect(root.querySelector('.cm-md-image-widget img')?.hasAttribute('src')).toBe(false);
  });

  it('shows the source of the image the cursor is on', () => {
    const { root, view } = mount(IMAGE);
    view.dispatch({ selection: { anchor: IMAGE.indexOf('A cat') }, effects: editTables });
    expect(root.querySelector('.cm-md-image-widget')).toBeNull();
    expect(root.querySelector('.cm-content')?.textContent).toContain(
      '![A cat](https://example.test/cat.png)',
    );
  });

  it('keeps the drawn image and diagram when a loaded image asks for a remeasure', () => {
    const { root, view } = mount(`${IMAGE}\n\n${DIAGRAM}`);
    view.dispatch({ selection: { anchor: 0 } });
    const img = root.querySelector('.cm-md-image-widget img');
    const diagram = root.querySelector('.cm-md-diagram-widget');
    expect(img).not.toBeNull();
    expect(diagram).not.toBeNull();
    img?.dispatchEvent(new Event('load'));
    // A rebuilt image would load again and remeasure again, without end.
    expect(root.querySelector('.cm-md-image-widget img')).toBe(img);
    expect(root.querySelector('.cm-md-diagram-widget')).toBe(diagram);
  });
});

describe('live markdown diagrams', () => {
  it('draws a mermaid fence while the cursor is outside it', () => {
    const { root, view } = mount(DIAGRAM);
    view.dispatch({ selection: { anchor: 0 } });
    const block = root.querySelector('.cm-md-diagram-widget .mermaid-block');
    expect(block?.classList.contains('mermaid-rendered')).toBe(true);
    expect(block?.textContent).toBe('graph TD\n  A --> B');
  });

  it('shows the fence source while the cursor is inside it', () => {
    const { root, view } = mount(DIAGRAM);
    view.dispatch({ selection: { anchor: DIAGRAM.indexOf('A --> B') }, effects: editTables });
    expect(root.querySelector('.cm-md-diagram-widget')).toBeNull();
    expect(root.querySelector('.cm-content')?.textContent).toContain('A --> B');
  });
});
