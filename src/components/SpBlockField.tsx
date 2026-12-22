import { createEffect, createSignal, createUniqueId, For, on, Show } from 'solid-js';
import { listPlannedSpBlocks, picksSpBlock } from '../store/store';
import type { SpBlockChoice, SpBlockTask } from '../../electron/shared/super-productivity-blocks';
import { sectionLabelStyle } from '../lib/theme';

/** The New task form's choice of Super Productivity block. */
export function SpBlockField(props: {
  projectId: string | null;
  value: SpBlockChoice;
  onChange: (choice: SpBlockChoice) => void;
}) {
  const id = createUniqueId();
  const [blocks, setBlocks] = createSignal<SpBlockTask[]>([]);
  let load = 0;

  createEffect(
    on(
      () => props.projectId,
      (projectId) => {
        // A list that arrives after the project changed belongs to the earlier one.
        const current = ++load;
        setBlocks([]);
        if (!projectId) return;
        void listPlannedSpBlocks(projectId).then((list) => {
          if (current === load && list) setBlocks(list);
        });
      },
    ),
  );

  let selectRef: HTMLSelectElement | undefined;
  const canPick = () => picksSpBlock(props.projectId);
  // A block that isn't listed (yet) stays selected, so what is sent is what shows.
  const isUnlisted = () =>
    props.value !== 'auto' &&
    props.value !== 'unplanned' &&
    !blocks().some((block) => block.id === props.value);

  const shown = () => (props.value === 'auto' && !canPick() ? 'unplanned' : props.value);
  // A select drops its value when the option showing it is replaced, as when the
  // blocks arrive, so it is set again after every change of the options.
  createEffect(() => {
    blocks();
    isUnlisted();
    const value = shown();
    if (selectRef) selectRef.value = value;
  });

  return (
    <div
      data-nav-field="sp-block"
      style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}
    >
      <label for={id} style={sectionLabelStyle}>
        Super Productivity block
      </label>
      <select
        ref={selectRef}
        id={id}
        class="project-select"
        onChange={(e) => props.onChange(e.currentTarget.value)}
      >
        <Show when={canPick()}>
          <option value="auto">Automatic</option>
        </Show>
        <option value="unplanned">Unplanned</option>
        <For each={blocks()}>{(block) => <option value={block.id}>{block.title}</option>}</For>
        <Show when={isUnlisted()}>
          <option value={props.value}>Chosen block</option>
        </Show>
      </select>
    </div>
  );
}
