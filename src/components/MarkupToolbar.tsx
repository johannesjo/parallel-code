import { For } from 'solid-js';
import { MARKUP_COLORS, type MarkupTool } from '../lib/image-markup';
import { mod } from '../lib/platform';
import { IconButton } from './IconButton';
import { UndoIcon } from './icons';

const TOOLS: { tool: MarkupTool; label: string }[] = [
  { tool: 'pen', label: 'Pen' },
  { tool: 'arrow', label: 'Arrow' },
  { tool: 'box', label: 'Box' },
  { tool: 'text', label: 'Text' },
];

export type CopyState = 'idle' | 'copied' | { error: string };

/** Tools, colours, undo and copy for marking up an image. */
export function MarkupToolbar(props: {
  tool: MarkupTool;
  color: string;
  copy: CopyState;
  error: string;
  canUndo: boolean;
  ready: boolean;
  onTool: (tool: MarkupTool) => void;
  onColor: (color: string) => void;
  onUndo: () => void;
  onCopy: () => void;
}) {
  const error = () => props.error || (typeof props.copy === 'object' ? props.copy.error : '');
  return (
    <div class="markup-toolbar" role="toolbar" aria-label="Markup tools">
      <div class="markup-group">
        <For each={TOOLS}>
          {(entry) => (
            <button
              type="button"
              class="markup-tool"
              aria-pressed={props.tool === entry.tool}
              onClick={() => props.onTool(entry.tool)}
            >
              {entry.label}
            </button>
          )}
        </For>
      </div>
      <div class="markup-group">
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
      <span class="markup-error" role="alert" title={error()}>
        {error()}
      </span>
      <IconButton
        icon={<UndoIcon />}
        title={`Undo (${mod}+Z)`}
        disabled={!props.canUndo}
        onClick={() => props.onUndo()}
      />
      <button
        type="button"
        class="markup-tool markup-copy"
        disabled={!props.ready}
        data-copied={props.copy === 'copied' ? '' : undefined}
        onClick={() => props.onCopy()}
      >
        {props.copy === 'copied' ? 'Copied' : 'Copy image'}
      </button>
    </div>
  );
}
