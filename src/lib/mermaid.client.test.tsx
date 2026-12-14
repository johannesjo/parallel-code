import { describe, expect, it, vi } from 'vitest';
import { renderMermaidIn } from './mermaid';

const rendered: string[] = [];

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: async (id: string, source: string) => {
      rendered.push(source);
      // Like Mermaid, ids inside the drawing (arrow markers, styles) start with the diagram's.
      return { svg: `<svg id="${id}"><marker id="${id}_pointEnd"></marker></svg>` };
    },
  },
}));

async function waitFor<T>(probe: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = probe();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Condition never became true');
}

function host(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

describe('renderMermaidIn', () => {
  it('renders a diagram whose data attribute the sanitizer stripped', async () => {
    rendered.length = 0;
    // What DOMPurify leaves of the placeholder: an arrow in the source means
    // the whole data-mermaid attribute is dropped, the text stays.
    const container = host('<div class="mermaid-block">graph TD;\n  A--&gt;B</div>');

    renderMermaidIn(container, 'k');

    await waitFor(() => container.querySelector('.mermaid-block.mermaid-rendered'));
    expect(rendered).toEqual(['graph TD;\n  A-->B']);
    expect(container.querySelector('.mermaid-block')?.innerHTML).toContain('<svg');
  });

  it('still prefers the data attribute when it survived', async () => {
    rendered.length = 0;
    const container = host(
      '<div class="mermaid-block" data-mermaid="graph TD; A---B">placeholder text</div>',
    );

    renderMermaidIn(container, 'k');

    await waitFor(() => container.querySelector('.mermaid-block.mermaid-rendered'));
    expect(rendered).toEqual(['graph TD; A---B']);
  });

  it('offers to enlarge a rendered diagram into a lightbox that Escape closes', async () => {
    rendered.length = 0;
    const container = host('<div class="mermaid-block" data-mermaid="graph TD; A---B">x</div>');

    renderMermaidIn(container, 'k');

    const block = await waitFor(() => container.querySelector('.mermaid-block.mermaid-rendered'));
    const enlarge = block.querySelector<HTMLButtonElement>('button.mermaid-enlarge');
    expect(enlarge?.getAttribute('aria-label')).toBe('Enlarge diagram');

    enlarge?.click();

    const lightbox = document.getElementById('lightbox');
    expect(lightbox?.getAttribute('role')).toBe('dialog');
    expect(lightbox?.querySelector('.lightbox-body svg')).not.toBeNull();
    expect(lightbox?.querySelector<SVGElement>('.lightbox-body svg')?.style.width).toBe('100%');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));

    expect(document.getElementById('lightbox')).toBeNull();
    expect(document.activeElement).toBe(enlarge);
  });

  it('shows an unchanged diagram again at once when its document re-renders', async () => {
    rendered.length = 0;
    const placeholder = '<div class="mermaid-block" data-mermaid="graph LR; Keep---Me">x</div>';
    const first = host(placeholder);
    renderMermaidIn(first, 'rerender');
    await waitFor(() => first.querySelector('.mermaid-block.mermaid-rendered'));

    // A document change rebuilds every block, so the same diagram arrives as a new placeholder.
    const second = host(placeholder);
    renderMermaidIn(second, 'rerender');

    const block = second.querySelector('.mermaid-block');
    expect(block?.classList.contains('mermaid-rendered')).toBe(true);
    expect(block?.querySelector('svg')).not.toBeNull();
    expect(block?.querySelector('button.mermaid-enlarge')).not.toBeNull();
    expect(rendered).toEqual(['graph LR; Keep---Me']);
  });

  it('gives each copy of a reused diagram its own ids', async () => {
    rendered.length = 0;
    const placeholder = '<div class="mermaid-block" data-mermaid="graph LR; Twice---Shown">x</div>';
    const first = host(placeholder);
    renderMermaidIn(first, 'twice');
    const firstSvg = await waitFor(() => first.querySelector('svg'));

    // The same document open in two panels: an arrow pointing at a duplicate id
    // draws the first copy's marker, which is invisible when that panel is hidden.
    const second = host(placeholder);
    renderMermaidIn(second, 'twice');
    const secondSvg = second.querySelector('svg');

    expect(secondSvg?.id).toBeTruthy();
    expect(secondSvg?.id).not.toBe(firstSvg.id);
    expect(second.querySelector('marker')?.id).toBe(`${secondSvg?.id}_pointEnd`);
    expect(rendered).toEqual(['graph LR; Twice---Shown']);
  });

  it('leaves an empty placeholder alone', async () => {
    rendered.length = 0;
    const container = host('<div class="mermaid-block">   </div>');

    renderMermaidIn(container, 'k');

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rendered).toEqual([]);
    expect(container.querySelector('.mermaid-rendered')).toBeNull();
  });
});
