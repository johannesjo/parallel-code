/**
 * Lights up the parts of a drawn Mermaid diagram that the tour is talking
 * about: the boxes whose label a sentence names. Works on the SVG Mermaid
 * leaves in the document, so nothing about the diagram is redrawn.
 */

const FOCUS = 'docws-tour-focus';
const FOCUSING = 'docws-tour-focusing';
/** Flowchart, state and class boxes and subgraphs; sequence participants are found by their label. */
const PARTS = 'g.node, g.cluster';
const ACTOR_LABELS = 'text.actor';

function drawnDiagram(block: Element): SVGSVGElement | null {
  return block.querySelector('.mermaid-block svg');
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function names(text: string, label: string): boolean {
  if (!label) return false;
  // Preserve case for single symbols so the article "a" does not name node A.
  const flags = [...label].length === 1 ? 'u' : 'iu';
  // Whole words: "DB" must not light up inside "DBA".
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(label)}($|[^\\p{L}\\p{N}])`, flags).test(
    text,
  );
}

/** Each part of the diagram with its label as the reader sees it. */
function partsOf(svg: SVGSVGElement): { element: Element; label: string }[] {
  const boxes = [...svg.querySelectorAll(PARTS)];
  const actors = [...svg.querySelectorAll(ACTOR_LABELS)].map(
    (label) => label.parentElement ?? label,
  );
  return [...boxes, ...actors].map((element) => {
    const label =
      element.querySelector('.label-group .nodeLabel') ??
      element.querySelector('.nodeLabel, .cluster-label, text.actor') ??
      element;
    const lines = [...label.querySelectorAll('tspan')];
    const text = lines.length
      ? lines.map((line) => line.textContent).join(' ')
      : label instanceof HTMLElement
        ? label.innerText
        : label.textContent;
    return { element, label: normalize(text ?? '') };
  });
}

/**
 * Marks the diagram's parts that `text` names and dims the rest; null or a
 * text naming no part clears every mark. A block without a drawn diagram is
 * left alone.
 */
export function focusDiagram(block: Element, text: string | null): void {
  const svg = drawnDiagram(block);
  if (!svg) return;
  const said = text ? normalize(text) : '';
  let any = false;
  for (const { element, label } of partsOf(svg)) {
    const hit = said !== '' && names(said, label);
    element.classList.toggle(FOCUS, hit);
    any ||= hit;
  }
  svg.classList.toggle(FOCUSING, any);
}
