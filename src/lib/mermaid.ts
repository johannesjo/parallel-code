/**
 * Renders the `.mermaid-block` placeholders that the markdown renderers emit
 * for ```mermaid fences into SVG diagrams.
 *
 * @param container element holding the freshly inserted markdown HTML
 * @param key unique per rendering surface, so ids stay distinct when the same
 *   document is on screen twice (inline plan tab and plan dialog, for example)
 */
import { createEnlargeButton } from './mermaid-lightbox';

// Any change to a document or plan rebuilds all of its blocks, while most of its
// diagrams stay as they were. Reusing their SVG skips Mermaid's layout, which can
// take a noticeable moment per diagram, and the flash of source text before it ends.
// shortcut: oldest-first eviction; add the theme to the key if diagrams ever follow it.
const MAX_CACHED_DIAGRAMS = 50;
const drawnDiagrams = new Map<string, Drawing>();
let drawings = 0;

/** An SVG and the id Mermaid drew it under, which prefixes every id inside it. */
interface Drawing {
  id: string;
  svg: string;
}

function nextDiagramId(key: string): string {
  drawings += 1;
  return `mermaid-${key}-${drawings}`;
}

function rememberDiagram(source: string, drawing: Drawing): void {
  drawnDiagrams.delete(source);
  drawnDiagrams.set(source, drawing);
  const oldest = drawnDiagrams.keys().next().value;
  if (drawnDiagrams.size > MAX_CACHED_DIAGRAMS && oldest !== undefined)
    drawnDiagrams.delete(oldest);
}

function showDiagram(el: HTMLElement, svg: string): void {
  el.innerHTML = svg; // nosemgrep: semgrep.no-inner-html-without-sanitize -- mermaid renders its own sanitized SVG from local markdown
  el.classList.add('mermaid-rendered');
  // Diagrams outgrow a prose column; the corner button shows them at
  // the size of the window.
  el.append(createEnlargeButton(el));
}

export function renderMermaidIn(container: HTMLElement | undefined, key: string): void {
  if (!container) return;
  const nodes = container.querySelectorAll<HTMLElement>('.mermaid-block:not(.mermaid-rendered)');
  const pending: { el: HTMLElement; source: string }[] = [];
  nodes.forEach((el) => {
    // The sanitizer strips any attribute whose value contains `-->`, which
    // is most flowchart arrows, so `data-mermaid` is gone for exactly the
    // diagrams people write most. The placeholder's own text is the same
    // source and survives sanitizing, so fall back to it.
    const source = el.getAttribute('data-mermaid') || el.textContent || '';
    if (!source.trim()) return;
    const drawn = drawnDiagrams.get(source);
    // A fresh id per copy: with the same document in two panels, arrows would
    // otherwise point at the first copy's markers, which a hidden panel doesn't draw.
    if (drawn === undefined) pending.push({ el, source });
    else showDiagram(el, drawn.svg.replaceAll(drawn.id, nextDiagramId(key)));
  });
  if (pending.length === 0) return;
  import('mermaid')
    .then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        theme: 'dark',
        // Keep failed diagrams as source; Mermaid otherwise leaves an error SVG in document.body.
        suppressErrorRendering: true,
      });
      for (const { el, source } of pending) {
        const id = nextDiagramId(key);
        mermaid
          .render(id, source)
          .then(({ svg }) => {
            rememberDiagram(source, { id, svg });
            showDiagram(el, svg);
          })
          .catch((err) => console.warn('[mermaid] render failed:', err));
      }
    })
    .catch((err) => console.warn('[mermaid] load failed:', err));
}
