import { For } from 'solid-js';
import { PROJECT_COLORS } from '../store/store';
import { sectionLabelStyle } from '../lib/theme';

/** Swatches for the project's colour; the selected one is framed. */
export function ProjectColorPicker(props: { color: string; onChange: (color: string) => void }) {
  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
      <span style={sectionLabelStyle}>Color</span>
      <div
        role="group"
        aria-label="Color"
        style={{ display: 'flex', gap: '8px', 'flex-wrap': 'wrap' }}
      >
        <For each={PROJECT_COLORS}>
          {({ name, color }) => (
            <button
              type="button"
              class="project-color-option"
              title={name}
              aria-label={name}
              aria-pressed={props.color === color}
              onClick={() => props.onChange(color)}
              style={{ background: color }}
            />
          )}
        </For>
      </div>
    </div>
  );
}
