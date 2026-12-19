import { For, Show, createMemo } from 'solid-js';
import {
  getTaskAttentionState,
  getTaskDotStatus,
  activateTaskFromPointer,
  store,
} from '../store/store';
import { openItemName, openPanelOrder } from '../store/navigation';
import { DOCUMENT_AGENT_TASK_PREFIX } from '../../electron/shared/project-page-agents';
import { isDocumentAgentTaskId } from '../documents/task-id';
import { DocStatusGlyph, heldDocState } from './DocStatusGlyph';
import { StatusDot } from './StatusDot';

/** Past this many open items the pills would clip silently against the title
 *  bar's reserved padding, so the strip collapses to one compact pill. */
const MAX_UNCOLLAPSED_ITEMS = 12;

/** Title-bar switcher: one named pill per open item. The active pill is
 *  accent-tinted; task pills carry the same status glyph as the sidebar so
 *  the bar doubles as an at-a-glance overview. Past 12 items it collapses to
 *  a single "name · current / total" pill — which keeps the active item's
 *  glyph, hints at other tasks needing input or failed, and opens the task
 *  switcher on click when the host provides one; without an open active item
 *  the pills stay. */
export function FocusModeTaskIndicators(props: {
  /** Opens the Cmd+K task switcher, whose open state lives in App. Without
   *  it (bare hosts, tests) the compact pill keeps re-activating the current
   *  item instead. */
  onOpenTaskSwitcher?: () => void;
}) {
  const panelOrder = createMemo(() => openPanelOrder());
  /** A coded task. A project page's document agent is an open item too, but
   *  it has no task status: it shows its own glyph and never needs attention. */
  const isTask = (id: string) => Boolean(store.tasks[id]) && !isDocumentAgentTaskId(id);
  const documentProjectId = (id: string) =>
    isDocumentAgentTaskId(id) ? id.slice(DOCUMENT_AGENT_TASK_PREFIX.length) : undefined;
  const items = () =>
    panelOrder().map((id) => ({
      id,
      isTask: isTask(id),
      documentProjectId: documentProjectId(id),
      name: openItemName(id),
    }));
  const current = () => panelOrder().indexOf(store.activeTaskId ?? '');
  const collapsed = () => items().length > MAX_UNCOLLAPSED_ITEMS && current() >= 0;
  const activeId = () => store.activeTaskId ?? '';
  // Other open tasks blocked on input or failed: the urgent states the
  // collapsed pill would otherwise hide (the active task's own glyph is
  // already on the pill, so it is not counted again here).
  const attentionCount = () => {
    let count = 0;
    for (const id of panelOrder()) {
      if (id === store.activeTaskId || !isTask(id)) continue;
      const attention = getTaskAttentionState(id);
      if (attention === 'needs_input' || attention === 'error') count++;
    }
    return count;
  };
  const compactLabel = () => {
    const base = `${openItemName(store.activeTaskId ?? '')}, current item (${current() + 1} of ${items().length})`;
    const attention = attentionCount();
    const attentionText = attention
      ? `, ${attention} other task${attention === 1 ? '' : 's'} ${attention === 1 ? 'needs' : 'need'} attention`
      : '';
    const switcherText = props.onOpenTaskSwitcher ? '. Activate to open the task switcher.' : '';
    return `${base}${attentionText}${switcherText}`;
  };

  // The board's cards carry the same glyphs, so the pills would only repeat them.
  return (
    <Show when={items().length > 0 && !store.boardView}>
      <div class="focus-mode-task-indicators">
        <Show
          when={collapsed()}
          fallback={
            <For each={items()}>
              {(item) => {
                const isActive = () => item.id === store.activeTaskId;
                return (
                  <button
                    type="button"
                    class={`focus-mode-task-indicator${isActive() ? ' active' : ''}`}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={() => activateTaskFromPointer(item.id)}
                    title={isActive() ? `${item.name} (current)` : `Switch to ${item.name}`}
                    aria-label={
                      isActive() ? `${item.name}, current item` : `Switch to ${item.name}`
                    }
                    aria-current={isActive() ? 'true' : undefined}
                  >
                    <Show when={item.documentProjectId}>
                      {(projectId) => <DocStatusGlyph state={heldDocState(projectId())} />}
                    </Show>
                    <Show when={item.isTask}>
                      <StatusDot
                        status={getTaskDotStatus(item.id)}
                        taskId={item.id}
                        size="sm"
                        attention={getTaskAttentionState(item.id)}
                      />
                    </Show>
                    <span class="focus-mode-task-indicator-name">{item.name}</span>
                  </button>
                );
              }}
            </For>
          }
        >
          <button
            type="button"
            class="focus-mode-task-indicator active focus-mode-task-indicator-compact"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              // With a switcher opener the pill's job is switching tasks, so
              // it opens the switcher rather than re-activating the item it
              // already shows (which would also race the switcher's focus).
              if (props.onOpenTaskSwitcher) props.onOpenTaskSwitcher();
              else if (store.activeTaskId) activateTaskFromPointer(store.activeTaskId);
            }}
            title={compactLabel()}
            aria-label={compactLabel()}
            aria-current="true"
          >
            {/* Same glyph the active item's uncollapsed pill shows, so
                crossing the threshold never hides its own status. */}
            <Show when={isTask(activeId())}>
              <StatusDot
                status={getTaskDotStatus(activeId())}
                taskId={activeId()}
                size="sm"
                attention={getTaskAttentionState(activeId())}
              />
            </Show>
            <Show when={documentProjectId(activeId())}>
              {(projectId) => <DocStatusGlyph state={heldDocState(projectId())} />}
            </Show>
            {/* Keep the active task's name visible (#212): the compact pill
                widens past 180px and the name span ellipsizes first — the
                counter and attention spans are flex:none + nowrap. */}
            <span class="focus-mode-task-indicator-name">
              {openItemName(store.activeTaskId ?? '')}
            </span>
            <span class="focus-mode-task-indicator-count">
              {`· ${current() + 1} / ${items().length}`}
            </span>
            <Show when={attentionCount() > 0}>
              <span class="focus-mode-task-indicator-attention">
                {`· ${attentionCount()} ${attentionCount() === 1 ? 'needs' : 'need'} attention`}
              </span>
            </Show>
          </button>
        </Show>
      </div>
    </Show>
  );
}
