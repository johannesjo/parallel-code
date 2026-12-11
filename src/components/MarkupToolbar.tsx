import { For } from 'solid-js';
import { MARKUP_COLORS, type MarkupTool } from '../lib/image-markup';
import { mod } from '../lib/platform';
import { ArrowUpIcon, CommentIcon, HandIcon, PencilIcon, UndoIcon } from './icons';

/** `view` looks without marking: zoom and drag around, as in an image viewer. */
export type ImageTool = MarkupTool | 'view';

const TOOLS = [
  { tool: 'view', label: 'View', icon: HandIcon },
  { tool: 'note', label: 'Comment', icon: CommentIcon },
  { tool: 'arrow', label: 'Arrow', icon: ArrowUpIcon },
  { tool: 'pen', label: 'Pen', icon: PencilIcon },
] as const;

export const MARKUP_HINTS: Record<ImageTool, string> = {
  view: 'Scroll or double-click to zoom, drag to move around. Pick a tool to comment or draw.',
  note: 'Click a spot or drag over an area to add a comment.',
  arrow: 'Drag from the tail to the point of the arrow.',
  pen: 'Drag to draw freehand.',
};

/** Tools, colours and undo for marking up an image. */
export function MarkupToolbar(props: {
  tool: ImageTool;
  color: string;
  canUndo: boolean;
  onTool: (tool: ImageTool) => void;
  onColor: (color: string) => void;
  onUndo: () => void;
}) {
  return (
    <div class="markup-toolbar" role="group" aria-label="Markup tools">
      <div class="markup-group markup-tool-picker" role="group" aria-label="Drawing tools">
        <For each={TOOLS}>
          {(entry) => (
            <button
              type="button"
              class="markup-button"
              title={MARKUP_HINTS[entry.tool]}
              aria-label={entry.label}
              aria-pressed={props.tool === entry.tool}
              onClick={() => props.onTool(entry.tool)}
            >
              <entry.icon class={entry.tool === 'arrow' ? 'markup-arrow-icon' : undefined} />
              <span class="markup-tool-label">{entry.label}</span>
            </button>
          )}
        </For>
      </div>
      <div class="markup-group markup-colors" role="group" aria-label="Stroke color">
        <For each={MARKUP_COLORS}>
          {(entry) => (
            <button
              type="button"
              class="markup-swatch"
              title={entry.name}
              aria-label={entry.name}
              aria-pressed={props.color === entry.color}
              disabled={props.tool !== 'arrow' && props.tool !== 'pen'}
              style={{ '--swatch': entry.color }}
              onClick={() => props.onColor(entry.color)}
            />
          )}
        </For>
      </div>
      <button
        type="button"
        class="markup-button"
        title={`Undo (${mod}+Z)`}
        aria-label="Undo"
        disabled={!props.canUndo}
        onClick={() => props.onUndo()}
      >
        <UndoIcon /> <span class="markup-tool-label">Undo</span>
      </button>
    </div>
  );
}
