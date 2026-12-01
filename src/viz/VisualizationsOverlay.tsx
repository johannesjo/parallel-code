import './visualizations.css';
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from 'solid-js';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SparkleIcon } from '../components/icons';
import { topDialog } from '../lib/dialog-stack';
import { VISUALIZATION_LIMITS } from '../../electron/shared/visualization';
import { createFocusRestore } from '../lib/focus-restore';
import { createFocusTrap } from '../lib/focus-trap';
import { errMessage } from '../lib/log';
import { isMac } from '../lib/platform';
import { store } from '../store/core';
import { DRAFT_OPEN_MESSAGE, openNewTaskDraft } from '../store/navigation';
import { showNotification } from '../store/notification';
import {
  removeVisualization,
  saveVisualization,
  setActiveVisualization,
  takeVisualizationsStopped,
  toggleVisualizations,
} from '../store/visualizations';
import { VIZ_AUTHORING_PROMPT } from './authoring-prompt';
import { activeVizPage, allVizPages, isBuiltInName } from './built-in';
import { closeVizAnswer } from './answer-state';
import { VizAnswerPanel } from './VizAnswerPanel';
import { VizFrame } from './VizFrame';

/** Above this view, which is itself a full-window layer (--z-overlay). */
const DIALOG_LAYER = 2100;

interface VisualizationsOverlayProps {
  onClose: () => void;
}

async function importPage(file: File): Promise<void> {
  try {
    const name = file.name.replace(/\.html?$/i, '');
    if (isBuiltInName(name))
      throw new Error('That is the name of a built-in visualization. Rename the file first.');
    // A character takes three bytes at most, so no page that fits is longer than
    // this. One byte more shows a file is too large without reading all of it.
    const readable = file.slice(0, VISUALIZATION_LIMITS.htmlLength * 3 + 1);
    saveVisualization(name, await readable.text());
  } catch (error) {
    showNotification(`Could not add “${file.name}”: ${errMessage(error)}`);
  }
}

/** Hands the user a New Task dialog whose prompt explains how to write a visualization. */
function buildWithAgent(): void {
  toggleVisualizations(false);
  if (!openNewTaskDraft({ prompt: VIZ_AUTHORING_PROMPT, projectId: null })) {
    showNotification(DRAFT_OPEN_MESSAGE);
  }
}

/** A page that is on show but not running, and why. */
interface Stopped {
  id: string;
  flooded: boolean;
}

/** Stands where the page would be. The header stays, so the page can be removed. */
function StoppedNotice(props: { name: string; flooded: boolean; onRun: () => void }) {
  return (
    <div class="viz-stopped" role="status">
      <p>
        {props.flooded
          ? `“${props.name}” was stopped: it sent the app more messages than it can keep up with. Remove it, or run it again.`
          : `“${props.name}” is not running. Run it, or remove it if it misbehaves.`}
      </p>
      <button type="button" class="viz-control" onClick={() => props.onRun()}>
        Run
      </button>
    </div>
  );
}

/** The full-window view that shows one visualization and lets the user pick, add or remove them. */
export function VisualizationsOverlay(props: VisualizationsOverlayProps) {
  let overlayRef: HTMLDivElement | undefined;
  let fileInput: HTMLInputElement | undefined;
  let picker: HTMLSelectElement | undefined;
  let stage: HTMLDivElement | undefined;
  const [removing, setRemoving] = createSignal(false);
  const page = createMemo(() => activeVizPage(store.visualizations, store.activeVisualizationId));
  const noDialog = () => topDialog() === null;
  // Asked for once, on opening: it holds back the page that was about to run.
  const [stopped, setStopped] = createSignal<Stopped | null>(
    takeVisualizationsStopped() ? { id: untrack(() => page().id), flooded: false } : null,
  );

  // Full-window, so Tab must not wander into the app behind (see ArenaOverlay).
  createFocusRestore(() => true);
  createFocusTrap(noDialog, () => overlayRef);

  // An effect, not the list's `value`: it runs once the list has rendered, and a
  // value naming a page that is only now being added to it would select nothing.
  createEffect(() => {
    const id = page().id;
    if (picker) picker.value = id;
  });

  onMount(() => {
    requestAnimationFrame(() => {
      if (overlayRef && !overlayRef.contains(document.activeElement)) overlayRef.focus();
    });
    // Tab inside the frame is the page's own: the trap above never sees it, and
    // past the page's last control focus would land in the app behind.
    const keepFocus = (event: FocusEvent) => {
      if (noDialog() && event.target instanceof Node && !overlayRef?.contains(event.target))
        overlayRef?.focus();
    };
    document.addEventListener('focusin', keepFocus);
    onCleanup(() => document.removeEventListener('focusin', keepFocus));
  });

  return (
    <div
      ref={overlayRef}
      class="viz-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Visualizations"
      tabIndex={-1}
    >
      <header class="viz-header" classList={{ 'is-mac': isMac }}>
        <h2 class="viz-title">Visualizations</h2>
        <select
          ref={picker}
          class="viz-control"
          aria-label="Visualization"
          onChange={(event) => setActiveVisualization(event.currentTarget.value)}
        >
          <For each={allVizPages(store.visualizations)}>
            {(option) => <option value={option.id}>{option.name}</option>}
          </For>
        </select>
        <div class="viz-actions">
          <button
            type="button"
            class="viz-control btn-with-icon"
            title="Start a task that writes a new visualization from your description"
            onClick={buildWithAgent}
          >
            <SparkleIcon size={12} />
            Build with an agent
          </button>
          <button
            type="button"
            class="viz-control"
            title="Add a visualization from an HTML file"
            onClick={() => fileInput?.click()}
          >
            Import…
          </button>
          <button
            type="button"
            class="viz-control"
            disabled={page().builtIn === true}
            title={page().builtIn ? 'Built-in visualizations stay' : `Remove “${page().name}”`}
            onClick={() => setRemoving(true)}
          >
            Remove
          </button>
          <button type="button" class="viz-control" onClick={() => props.onClose()}>
            Close
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".html,.htm,text/html"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // Cleared so picking the same file again, after editing it, imports it again.
            event.currentTarget.value = '';
            if (file) void importPage(file);
          }}
        />
      </header>
      {/* A frame per page: a page is written into its frame once and never swapped. */}
      <Show when={page().id} keyed>
        {(id) => (
          <Show
            when={stopped()?.id !== id}
            fallback={
              <StoppedNotice
                name={page().name}
                flooded={stopped()?.flooded === true}
                onRun={() => setStopped(null)}
              />
            }
          >
            {/* The panel after the frame: Tab past the page's last control reaches it. */}
            <div ref={stage} class="viz-stage">
              <VizFrame
                page={page()}
                dialogLayer={DIALOG_LAYER}
                // Escape in the page closes an open answer panel before the view.
                onClose={() => closeVizAnswer() || props.onClose()}
                onFlood={() => setStopped({ id, flooded: true })}
              />
              {/* Inside the page's own branch, so it closes with the page that opened it. */}
              <VizAnswerPanel
                restoreFocus={() =>
                  (stage?.querySelector<HTMLIFrameElement>('.viz-frame') ?? overlayRef)?.focus()
                }
              />
            </div>
          </Show>
        )}
      </Show>
      <ConfirmDialog
        open={removing()}
        zIndex={DIALOG_LAYER}
        title={`Remove “${page().name}”?`}
        message="The visualization is removed from the app. The file it was imported from stays where it is."
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          setRemoving(false);
          removeVisualization(page().id);
        }}
        onCancel={() => setRemoving(false)}
      />
    </div>
  );
}
