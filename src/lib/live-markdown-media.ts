/**
 * Shows a document's images and Mermaid diagrams in the live Markdown editor
 * while the caret is elsewhere, the way live-markdown-table shows tables. The
 * caret on an image's line or inside a diagram's fence shows the source.
 */
import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Transaction,
} from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { editTables, isEditEffect } from './live-markdown-table';
import { renderMermaidIn } from './mermaid';
import { errMessage, warn } from './log';

/** Turns an image `src` into something an `<img>` can show; null when it cannot be resolved. */
export type ImageResolver = (src: string) => Promise<string> | null;

// Estimates for media not yet drawn: unmeasured, a block widget counts as one
// line, so the scrollbar would jump as each one off screen is first drawn.
const IMAGE_ESTIMATE_PX = 180;
const DIAGRAM_ESTIMATE_PX = 240;

const remeasureMedia = StateEffect.define<null>();

// What each widget's DOM shows: a remeasure raises every widget's generation,
// and rebuilding an image would load it again and remeasure again, forever.
const drawnFrom = new WeakMap<HTMLElement, string>();

/** An image or diagram arriving late changes its height without any edit. */
const remeasure = (view: EditorView, dom: HTMLElement): void => {
  if (dom.isConnected) view.dispatch({ effects: remeasureMedia.of(null) });
};

/** Puts the caret at the widget's source, which shows it. */
function revealSource(view: EditorView, dom: HTMLElement, event: MouseEvent): void {
  if (event.button !== 0) return;
  // The diagram's own controls (enlarge) keep their click.
  if (event.target instanceof Element && event.target.closest('button')) return;
  event.preventDefault();
  view.dispatch({ selection: { anchor: view.posAtDOM(dom) }, effects: editTables });
  view.focus();
}

const directSource = /^(?:https?:|data:image\/)/i;

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly resolve: ImageResolver | undefined,
    readonly generation: number,
  ) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.generation === this.generation;
  }

  // A new generation keeps the DOM; CodeMirror measures a widget it updates.
  override updateDOM(dom: HTMLElement): boolean {
    return drawnFrom.get(dom) === this.key();
  }

  override get estimatedHeight(): number {
    return IMAGE_ESTIMATE_PX;
  }

  private key(): string {
    return `${this.src}\n${this.alt}`;
  }

  override toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-md-image-widget';
    drawnFrom.set(dom, this.key());
    const img = document.createElement('img');
    img.alt = this.alt;
    img.addEventListener('load', () => remeasure(view, dom), { once: true });
    dom.append(img);
    const shown = this.resolve?.(this.src) ?? null;
    if (shown) {
      void shown.then(
        (url) => img.setAttribute('src', url),
        (error: unknown) => {
          // A file that cannot be read stays a broken image, as in a browser.
          warn('documents', `Could not load image ${this.src}: ${errMessage(error)}`);
        },
      );
    } else if (directSource.test(this.src)) {
      img.setAttribute('src', this.src);
    }
    dom.addEventListener('mousedown', (event) => revealSource(view, dom, event));
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class DiagramWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly generation: number,
  ) {
    super();
  }

  override eq(other: DiagramWidget): boolean {
    return other.source === this.source && other.generation === this.generation;
  }

  override updateDOM(dom: HTMLElement): boolean {
    return drawnFrom.get(dom) === this.source;
  }

  override get estimatedHeight(): number {
    return DIAGRAM_ESTIMATE_PX;
  }

  override toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-md-diagram-widget';
    drawnFrom.set(dom, this.source);
    const block = document.createElement('div');
    block.className = 'mermaid-block';
    block.textContent = this.source;
    dom.append(block);
    // Diagrams already drawn once come from the cache, at once.
    renderMermaidIn(dom, 'live-editor');
    // A drawing that is still being made changes the height when it lands.
    const observer = new MutationObserver(() => {
      observer.disconnect();
      remeasure(view, dom);
    });
    observer.observe(dom, { childList: true, subtree: true });
    dom.addEventListener('mousedown', (event) => revealSource(view, dom, event));
    return dom;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** Alt text and source of an `Image` node, or null when it has no source. */
function readImage(
  state: EditorState,
  node: {
    from: number;
    to: number;
    getChildren(name: string): Array<{ from: number; to: number }>;
  },
): { src: string; alt: string } | null {
  const url = node.getChildren('URL')[0];
  if (!url) return null;
  const marks = node.getChildren('LinkMark');
  const altEnd = marks[1]?.from ?? url.from;
  const alt = state.sliceDoc(node.from + 2, altEnd);
  const src = state.sliceDoc(url.from, url.to).replace(/^<(.*)>$/, '$1');
  return src ? { src, alt } : null;
}

const touches = (state: EditorState, from: number, to: number): boolean =>
  state.selection.ranges.some((range) => range.from <= to && range.to >= from);

function buildMedia(
  state: EditorState,
  options: { inUse: boolean; generation: number; resolve?: ImageResolver },
): DecorationSet {
  const { doc } = state;
  const ranges: Range<Decoration>[] = [];
  const lineImages = new Map<number, number>();
  const tree = syntaxTree(state);
  // Top-level blocks only: inside a quote or list the lines share their
  // markers with a block widget, as for tables.
  tree.iterate({
    enter: (node) => {
      if (node.name === 'Document') return true;
      if (node.name === 'FencedCode') {
        const info = node.node.getChild('CodeInfo');
        const text = node.node.getChild('CodeText');
        const language = info ? state.sliceDoc(info.from, info.to).trim().toLowerCase() : '';
        if (language !== 'mermaid' || !text) return false;
        const from = doc.lineAt(node.from).from;
        const to = doc.lineAt(Math.max(node.from, node.to - 1)).to;
        if (options.inUse && touches(state, from, to)) return false;
        const source = state.sliceDoc(text.from, text.to);
        if (!source.trim()) return false;
        const widget = new DiagramWidget(source, options.generation);
        ranges.push(Decoration.replace({ widget, block: true }).range(from, to));
        return false;
      }
      if (node.name === 'Paragraph' && node.node.parent?.name === 'Document') return true;
      if (node.name === 'Link') return true;
      if (node.name !== 'Image') return false;
      const image = readImage(state, node.node);
      if (!image) return false;
      const line = doc.lineAt(node.from);
      lineImages.set(line.from, (lineImages.get(line.from) ?? 0) + 1);
      if (options.inUse && touches(state, line.from, line.to)) return false;
      const widget = new ImageWidget(image.src, image.alt, options.resolve, options.generation);
      // An image that is the whole line stands in for it; amid text it hangs under the line.
      const alone =
        lineImages.get(line.from) === 1 &&
        line.text.trim() === state.sliceDoc(node.from, node.to) &&
        node.to <= line.to;
      ranges.push(
        alone
          ? Decoration.replace({ widget, block: true }).range(line.from, line.to)
          : Decoration.widget({ widget, block: true, side: 1 }).range(line.to),
      );
      return false;
    },
  });
  return Decoration.set(ranges, true);
}

interface MediaState {
  inUse: boolean;
  generation: number;
  decorations: DecorationSet;
}

const affectsMedia = (tr: Transaction): boolean =>
  tr.docChanged || tr.selection !== undefined || syntaxTree(tr.startState) !== syntaxTree(tr.state);

/** Images and Mermaid diagrams for the live Markdown editor; see the module comment. */
export function liveMedia(resolve?: ImageResolver): Extension {
  const build = (state: EditorState, inUse: boolean, generation: number) =>
    buildMedia(state, { inUse, generation, resolve });
  const field = StateField.define<MediaState>({
    create: (state) => ({ inUse: false, generation: 0, decorations: build(state, false, 0) }),
    update: (value, tr) => {
      const inUse = value.inUse || tr.effects.some(isEditEffect);
      const again = tr.effects.some((effect) => effect.is(remeasureMedia));
      if (inUse === value.inUse && !again && !affectsMedia(tr)) return value;
      const generation = value.generation + (again ? 1 : 0);
      return { inUse, generation, decorations: build(tr.state, inUse, generation) };
    },
    // Block widgets must come from a state field.
    provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
  });
  return [field, mediaTheme];
}

const mediaTheme = EditorView.theme({
  // Padding rather than margin: CodeMirror measures a block widget's box.
  '.cm-md-image-widget, .cm-md-diagram-widget': {
    padding: '4px 0',
    // Out of the content's min-content measurement, so a wide diagram scrolls
    // inside its box instead of widening the whole editor.
    contain: 'inline-size',
    whiteSpace: 'normal',
    cursor: 'text',
  },
  '.cm-md-image-widget img': { display: 'block', maxWidth: '100%', height: 'auto' },
  '.cm-md-diagram-widget .mermaid-block': { maxWidth: '100%', overflowX: 'auto' },
});
