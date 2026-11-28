import { For, Show, createMemo } from 'solid-js';
import {
  getTaskAttentionState,
  getTaskDotStatus,
  activateTaskFromPointer,
  store,
} from '../store/store';
import { openItemName, openPanelOrder } from '../store/navigation';
import { StatusDot } from './StatusDot';

/** Past this many open items the pills would clip silently against the title
 *  bar's reserved padding, so the strip collapses to one compact pill. */
const MAX_UNCOLLAPSED_ITEMS = 12;

/** Title-bar switcher: one named pill per open item. The active pill is
 *  accent-tinted; task pills carry the same status glyph as the sidebar so
 *  the bar doubles as an at-a-glance overview. Past 12 items it collapses to
 *  a single "name · current / total" pill; without an open active item the
 *  pills stay. */
export function FocusModeTaskIndicators() {
  const panelOrder = createMemo(() => openPanelOrder());
  const items = () =>
    panelOrder().map((id) => ({
      id,
      isTask: Boolean(store.tasks[id]),
      name: openItemName(id),
    }));
  const current = () => panelOrder().indexOf(store.activeTaskId ?? '');
  const collapsed = () => items().length > MAX_UNCOLLAPSED_ITEMS && current() >= 0;
  const compactLabel = () =>
    `${openItemName(store.activeTaskId ?? '')}, current item (${current() + 1} of ${items().length})`;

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
              if (store.activeTaskId) activateTaskFromPointer(store.activeTaskId);
            }}
            title={compactLabel()}
            aria-label={compactLabel()}
            aria-current="true"
          >
            {/* Keep the active task's name visible (#212): the pill caps at
                180px and the name span ellipsizes first — the counter span is
                flex:none + nowrap, so it never shrinks or wraps. */}
            <span class="focus-mode-task-indicator-name">
              {openItemName(store.activeTaskId ?? '')}
            </span>
            <span class="focus-mode-task-indicator-count">
              {`· ${current() + 1} / ${items().length}`}
            </span>
          </button>
        </Show>
      </div>
    </Show>
  );
}
