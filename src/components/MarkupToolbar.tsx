import { For } from 'solid-js';
import { MARKUP_COLORS, type MarkupTool } from '../lib/image-markup';
import { mod } from '../lib/platform';
import { IconButton } from './IconButton';
import { UndoIcon } from './icons';

const TOOLS: { tool: MarkupTool; label: string; title: string }[] = [
  { tool: 'note', label: 'Comment', title: 'Click a spot or drag an area to comment on it' },
  { tool: 'arrow', label: 'Arrow', title: 'Drag to point at something' },
  { tool: 'pen', label: 'Pen', title: 'Draw freehand' },
];

/** Tools, colours and undo for marking up an image. */
export function MarkupToolbar(props: {
  tool: MarkupTool;
  color: string;
  canUndo: boolean;
  onTool: (tool: MarkupTool) => void;
  onColor: (color: string) => void;
  onUndo: () => void;
}) {
  return (
    <div class="markup-toolbar" role="toolbar" aria-label="Markup tools">
      <div class="markup-group">
        <For each={TOOLS}>
          {(entry) => (
            <button
              type="button"
              class="markup-tool"
              title={entry.title}
              aria-pressed={props.tool === entry.tool}
              onClick={() => props.onTool(entry.tool)}
            >
              {entry.label}
            </button>
          )}
        </For>
      </div>
      {/* Comments keep their own colour; hidden rather than removed, so nothing shifts. */}
      <div
        class="markup-group"
        style={{ visibility: props.tool === 'note' ? 'hidden' : undefined }}
      >
        <For each={MARKUP_COLORS}>
          {(entry) => (
            <button
              type="button"
              class="markup-swatch"
              title={entry.name}
              aria-label={entry.name}
              aria-pressed={props.color === entry.color}
              style={{ background: entry.color }}
              onClick={() => props.onColor(entry.color)}
            />
          )}
        </For>
      </div>
      <span class="screen-viewer-spacer" />
      <IconButton
        icon={<UndoIcon />}
        title={`Undo (${mod}+Z)`}
        disabled={!props.canUndo}
        onClick={() => props.onUndo()}
      />
    </div>
  );
}
