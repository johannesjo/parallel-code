import { For, Show, createResource } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { MemoryEntry, MemoryView } from '../../electron/shared/memory';
import { invoke } from '../lib/ipc';
import { sf } from '../lib/fontScale';
import { sectionLabelStyle, theme } from '../lib/theme';
import { memoryRevision } from '../store/memory';
import { getProject } from '../store/store';
import type { Task } from '../store/types';

/** The task's own memory proposals that wait for the user. */
async function taskProposals(args: {
  projectId: string;
  projectPath: string;
  taskId: string;
}): Promise<MemoryEntry[]> {
  const view = await invoke<MemoryView>(IPC.MemoryRead, {
    projectId: args.projectId,
    projectPath: args.projectPath,
  });
  return view.entries.filter(
    (entry) =>
      entry.status === 'proposed' &&
      entry.source.kind === 'agent' &&
      entry.source.taskId === args.taskId,
  );
}

/**
 * What the task's agent proposed to remember, reviewed where the user already
 * looks. Every box starts unticked: ticking is the review, so nothing is
 * accepted by default. Ticked ones are accepted when the dialog's main action
 * runs; the rest wait in the Library.
 */
export function FinishMemoryProposals(props: {
  task: Task;
  open: boolean;
  selected: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const [proposals] = createResource(() => {
    if (!props.open) return null;
    const project = getProject(props.task.projectId);
    if (!project || project.kind === 'document') return null;
    return {
      projectId: project.id,
      projectPath: project.path,
      taskId: props.task.id,
      revision: memoryRevision(),
    };
  }, taskProposals);
  // Reading an errored resource throws; a failed read shows nothing here.
  const list = () => (proposals.error ? [] : (proposals.latest ?? []));
  const toggle = (id: string, on: boolean) =>
    props.onChange(on ? [...props.selected, id] : props.selected.filter((x) => x !== id));

  return (
    <Show when={list().length > 0}>
      <section style={{ 'margin-top': '16px', 'font-size': '13px' }}>
        <div style={{ ...sectionLabelStyle, 'font-size': sf(11), 'margin-bottom': '6px' }}>
          Remember for this project
        </div>
        <For each={list()}>
          {(entry) => (
            <label
              style={{
                display: 'flex',
                gap: '8px',
                'align-items': 'flex-start',
                padding: '4px 0',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={props.selected.includes(entry.id)}
                onChange={(e) => toggle(entry.id, e.currentTarget.checked)}
                style={{ 'margin-top': '2px', cursor: 'pointer' }}
              />
              <span>
                <span style={{ 'font-weight': 600 }}>{entry.summary}</span>
                <span style={{ display: 'block', color: theme.fgMuted }}>{entry.text}</span>
              </span>
            </label>
          )}
        </For>
        <p style={{ margin: '4px 0 0', color: theme.fgMuted }}>
          Ticked entries join the project memory when you finish; the rest wait in the Library.
        </p>
      </section>
    </Show>
  );
}
