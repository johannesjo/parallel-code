import { Show, createSignal, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import {
  store,
  updateTaskNotes,
  setTaskFocusedPanel,
  sendPrompt,
  isAgentAskingQuestion,
  isPanelFocused,
  isTaskSectionCollapsed,
  setTaskSectionCollapsed,
} from '../store/store';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { useFocusRegistration } from '../lib/focus-registration';
import { ArrowDownIcon } from './icons';
import { SectionCollapseToggle } from './SectionCollapseToggle';
import { SUPPORT_PANE_MIN_HEIGHT } from '../lib/layout-sizes';
import { UnderstandButton } from './understanding/UnderstandButton';
import { HoverHint } from './understanding/HoverHint';
import {
  planTourSubject,
  type UnderstandingTourController,
} from '../lib/create-understanding-tour';
import type { Task } from '../store/types';
import { taskPlanHandoffBlocker } from '../store/plan-handoff';

interface TaskNotesBodyProps {
  task: Task;
  agentId: string;
  onPlanFullscreen: () => void;
  /** The card tours: what the Agent Tour button reports on. */
  understanding: UnderstandingTourController;
  /** The plan's tour, which plays on the plan itself: what Take Tour reports on. */
  planTour: UnderstandingTourController;
  onPlanTour: () => void;
  /** Opens the tour the agent published for this task, if there is one. */
  onAgentTour?: () => void;
}

/** Inset of the send button from the notes panel's bottom-right corner. */
const OVERLAY_INSET = '6px';

const sendButtonStyle: JSX.CSSProperties = {
  position: 'absolute',
  bottom: OVERLAY_INSET,
  right: OVERLAY_INSET,
  'z-index': '1',
};

/** What the footer bar adds: `.change-tour-action` min-height plus its border-top. */
const TOUR_FOOTER_HEIGHT = 31;

/** Whether the plan/tour action bar shows under the notes editor. */
function hasTourFooter(task: Task): boolean {
  return !!(store.showPlans && task.planContent) || !!task.agentTour;
}

/**
 * Height the notes pane needs. Panels that host it use this as their floor:
 * a host shorter than the pane clips its bottom edge, focus ring included.
 */
export function notesMinHeight(task: Task): number {
  // Focus mode's taller floor is for the stacked row; in the split side column
  // notes can be dragged down to the normal floor, focus mode or not.
  const tall = store.focusMode && !store.taskSplitMode[task.id];
  const editor = tall ? 240 : SUPPORT_PANE_MIN_HEIGHT;
  return editor + (hasTourFooter(task) ? TOUR_FOOTER_HEIGHT : 0);
}

export function TaskNotesBody(props: TaskNotesBodyProps) {
  const [sendingNotes, setSendingNotes] = createSignal(false);
  // Per-task collapse (persisted under panelUserSize; see ui.ts). While
  // collapsed only the heading row shows; the floor drops to it as well so
  // the hosting panel cell cannot keep the pane's full height.
  const notesCollapsed = () => isTaskSectionCollapsed(props.task.id, 'notes');

  async function handleSendNotes() {
    if (sendingNotes()) return;
    const val = props.task.notes?.trim();
    if (!val) return;
    if (!props.agentId) return;
    if (isAgentAskingQuestion(props.agentId)) return;
    setSendingNotes(true);
    try {
      await sendPrompt(props.task.id, props.agentId, val);
    } catch (e) {
      console.error('Failed to send notes to prompt:', e);
    } finally {
      setSendingNotes(false);
    }
  }

  const canSendNotes = () =>
    !sendingNotes() &&
    !!props.task.notes?.trim() &&
    !!props.agentId &&
    !isAgentAskingQuestion(props.agentId);
  let notesRef: HTMLTextAreaElement | undefined;
  onMount(() => {
    useFocusRegistration(`${props.task.id}:notes`, () => notesRef?.focus());
  });

  // Keep notes visible and stable while typing; plans open in the viewer.
  const isEmpty = () => !props.task.notes?.trim();
  const showPlanActions = () => !!(store.showPlans && props.task.planContent);
  /** What the collapsed header must not hide (#204): the Review Plan and tour
   *  actions live in the footer the collapse hides, so the header names them
   *  — like the summary the collapsed Changed Files header keeps. */
  const collapsedHint = () => {
    const hasPlan = showPlanActions();
    const hasTour = !!props.task.agentTour;
    if (hasPlan && hasTour) return '· Plan & tour available';
    if (hasPlan) return '· Plan available';
    if (hasTour) return '· Tour available';
    return '';
  };
  /** Worktree-relative, so the hint shows which of the plan folders it came from. */
  const planFile = () => props.task.planPath ?? props.task.planFileName ?? 'plan.md';

  return (
    <div
      class="task-notes-body focusable-panel"
      data-empty={isEmpty()}
      data-panel-focused={isPanelFocused(props.task.id, 'notes') ? 'true' : 'false'}
      style={{
        width: '100%',
        // `height: 100%` fills the cell while expanded; collapsed the section
        // stacks as a plain column, so the header row is content-sized.
        height: notesCollapsed() ? undefined : '100%',
        'min-height': notesCollapsed() ? undefined : `${notesMinHeight(props.task)}px`,
        // A stacked column must not shrink the collapsed header below its
        // floor when an ancestor look gives `.focusable-panel` overflow hidden.
        'flex-shrink': notesCollapsed() ? '0' : undefined,
        display: 'flex',
        'flex-direction': 'column',
      }}
      onPointerDown={() => {
        // The collapsed header still shows, but the navigation grid no longer
        // lists the section: clicking it must not write focusedPanel or paint
        // data-panel-focused on a panel the keyboard cannot reach.
        if (!notesCollapsed()) setTaskFocusedPanel(props.task.id, 'notes');
      }}
    >
      <div class="task-pane-heading" style={{ 'font-size': sf(11) }}>
        <SectionCollapseToggle
          collapsed={notesCollapsed}
          controlsId={`${props.task.id}-notes-body`}
          showLabel="Show notes"
          hideLabel="Hide notes"
          onToggle={() => setTaskSectionCollapsed(props.task.id, 'notes', !notesCollapsed())}
        />
        Notes
        <Show when={notesCollapsed() ? collapsedHint() : ''}>
          {(hint) => (
            <span
              title="Expand Notes to review the plan or start a tour"
              style={{
                'min-width': '0',
                overflow: 'hidden',
                'text-overflow': 'ellipsis',
                'white-space': 'nowrap',
              }}
            >
              {hint()}
            </span>
          )}
        </Show>
      </div>
      {/* Hidden, not unmounted, while collapsed (#204): the pane keeps its DOM
          state and its focus registration, matching the ArchivedChildrenGroup
          disclosure pattern. The wrapper also carries the tour footer — it is
          sticky, so leaving it outside would paint it over (or below) the
          header row while collapsed. `display: contents` when expanded keeps
          editor and footer behaving as direct flex children of the section
          root, exactly as before the wrapper existed. */}
      <div
        id={`${props.task.id}-notes-body`}
        style={{
          display: notesCollapsed() ? 'none' : 'contents',
        }}
      >
        <div
          style={{
            flex: '1',
            display: 'flex',
            'flex-direction': 'column',
            position: 'relative',
            'min-height': '0',
          }}
        >
          <textarea
            ref={(el) => (notesRef = el)}
            value={props.task.notes}
            onInput={(e) => updateTaskNotes(props.task.id, e.currentTarget.value)}
            aria-label="Task notes"
            placeholder="Add a note…"
            style={{
              width: '100%',
              flex: '1',
              background: theme.taskPanelBg,
              border: 'none',
              // The right padding keeps every line clear of the send button overlaid in the corner.
              padding: '8px 36px 32px 12px',
              color: theme.fg,
              'font-size': sf(12),
              'font-family': "'JetBrains Mono', monospace",
              resize: 'none',
              outline: 'none',
            }}
          />
          <div style={sendButtonStyle}>
            <button
              class="send-notes-btn"
              type="button"
              disabled={!canSendNotes()}
              onClick={() => void handleSendNotes()}
              title="Send notes as a prompt to the agent"
              aria-label="Send notes as a prompt to the agent"
              style={{
                width: '22px',
                height: '22px',
                padding: '0',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                background: theme.bgInput,
                color: theme.fg,
                border: `1px solid ${theme.border}`,
                'border-radius': '50%',
                cursor: canSendNotes() ? 'pointer' : 'default',
                opacity: canSendNotes() ? '1' : '0.4',
              }}
            >
              <ArrowDownIcon size={12} />
            </button>
          </div>
        </div>
        {/* The same flat bar the Changed Files panel uses for its Change Tour, so
            these actions sit beside the note instead of covering the text in it. */}
        <Show when={hasTourFooter(props.task)}>
          <div class="change-tour-footer notes-tour-footer">
            <div class="change-tour-row">
              <Show when={showPlanActions()}>
                {/* Which file the app settled on is not obvious from the button, and
                  a worktree can hold several candidates; the hint names it. */}
                <HoverHint
                  hint={() => (
                    <>
                      <strong class="tour-hint-heading">Plan for this task</strong>
                      <code class="tour-hint-subject" title={planFile()}>
                        {planFile()}
                      </code>
                      <p class="tour-hint-body">
                        Detected automatically: the most recently changed plan file in this
                        worktree. Writing a newer one replaces it here.
                      </p>
                      <p class="tour-hint-action">
                        {taskPlanHandoffBlocker(props.task.id)
                          ? 'Click to open it.'
                          : 'Click to open it, or to implement it in a fresh session.'}
                      </p>
                    </>
                  )}
                >
                  {(describedBy) => (
                    <button
                      type="button"
                      class="change-tour-action"
                      aria-haspopup="dialog"
                      aria-describedby={describedBy()}
                      onClick={() => props.onPlanFullscreen()}
                    >
                      <span class="change-tour-action-label">Review Plan</span>
                    </button>
                  )}
                </HoverHint>
                <UnderstandButton
                  label="Take Tour"
                  tour={props.planTour}
                  kind="plan"
                  subject={planTourSubject(props.task)}
                  onClick={() => props.onPlanTour()}
                  modelMenu
                />
              </Show>
              {/* The agent publishes a tour on request; the button keeps it reachable
                after the viewer is closed. */}
              <Show when={props.task.agentTour}>
                {(agentTour) => (
                  <UnderstandButton
                    label="Agent Tour"
                    tour={props.understanding}
                    kind="agent"
                    subject={agentTour().payload.subject}
                    onClick={() => props.onAgentTour?.()}
                  />
                )}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </div>
  );
}
