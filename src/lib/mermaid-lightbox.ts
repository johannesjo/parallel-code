/**
 * A rendered mermaid diagram at the size of the window. Plain DOM rather
 * than a component so every markdown surface (task notes, the plan dialog,
 * document workspaces) gets it from `renderMermaidIn` alone.
 */
import { openLightbox } from './lightbox';

const ENLARGE_GLYPH =
  '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.75 10a.75.75 0 0 1 .75.75v2.69l3.22-3.22a.75.75 0 1 1 1.06 1.06L3.56 14.5h2.69a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75v-4.5a.75.75 0 0 1 .75-.75Zm12.5-4a.75.75 0 0 1-.75-.75V2.56l-3.22 3.22a.75.75 0 1 1-1.06-1.06L12.44 1.5H9.75a.75.75 0 0 1 0-1.5h4.5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-.75.75Z"/></svg>';

/** Shows `svg` over the whole window until Esc, the close button or the backdrop. */
export function openMermaidLightbox(svg: SVGSVGElement, returnFocusTo?: HTMLElement): void {
  // Mermaid pins its SVG to the width it was laid out at; the copy scales to
  // the box instead, keeping the diagram's own aspect through its viewBox.
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.removeAttribute('width');
  copy.removeAttribute('height');
  copy.style.maxWidth = 'none';
  copy.style.width = '100%';
  copy.style.height = '100%';
  openLightbox(copy, 'Diagram', returnFocusTo);
}

/** The corner button a rendered diagram gets: opens it in the lightbox. */
export function createEnlargeButton(block: HTMLElement): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mermaid-enlarge';
  button.setAttribute('aria-label', 'Enlarge diagram');
  button.title = 'Enlarge diagram';
  button.innerHTML = ENLARGE_GLYPH; // nosemgrep: semgrep.no-inner-html-without-sanitize -- constant icon markup
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    const svg = block.querySelector('svg');
    if (svg) openMermaidLightbox(svg, button);
  });
  return button;
}
