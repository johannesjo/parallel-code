import { For, Show } from 'solid-js';
import { parseUnifiedDiff, type Hunk } from '../lib/unified-diff-parser';

/**
 * Where a hunk's first change sits in the new text. A hunk opens with unchanged
 * context lines, and a deleted file or a deletion at the very top starts at 0.
 */
function firstChangedLine(hunk: Hunk): number {
  const lead = hunk.lines.findIndex((line) => line.type !== 'context');
  return Math.max(hunk.newStart + Math.max(lead, 0), 1);
}

/** Compact unified-diff renderer for the source toggle in compare and history. */
export function SourceDiff(props: { raw: string }) {
  const files = () => parseUnifiedDiff(props.raw);
  return (
    <div class="docws-diff">
      <Show when={files().length === 0}>
        <div class="docws-empty">No source changes.</div>
      </Show>
      <For each={files()}>
        {(file) => (
          <div>
            <For each={file.hunks}>
              {(hunk) => (
                <div>
                  {/* Writers read this, not git: the line a change starts on says
                      where it is; hunk ranges and counts say nothing more to them. */}
                  <div class="docws-diff-line docws-diff-hunk">Line {firstChangedLine(hunk)}</div>
                  <For each={hunk.lines}>
                    {(line) => (
                      <div
                        class="docws-diff-line"
                        classList={{
                          'docws-diff-add': line.type === 'add',
                          'docws-diff-remove': line.type === 'remove',
                        }}
                      >
                        {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                        {line.content}
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}
