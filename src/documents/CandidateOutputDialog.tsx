import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
} from 'solid-js';
import { Dialog } from '../components/Dialog';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { getProject } from '../store/projects';
import { modelLabel } from './model-choice';
import { documentStore } from './store';
import { openCandidateOutput, workspaceUi } from './workspace-ui';

/** How often a running candidate's log is re-read. */
const LIVE_POLL_MS = 1_000;

/**
 * What one one-shot candidate printed: the readable log the run streamed,
 * read back from disk so it is there after the run finished or the app
 * restarted. A running candidate's log grows while the dialog is open.
 */
export function CandidateOutputDialog() {
  const [text, setText] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  let bodyRef: HTMLPreElement | undefined;
  let closeRef: HTMLButtonElement | undefined;
  const id = createUniqueId();
  const target = () => workspaceUi.output;
  const run = () => {
    const t = target();
    return t ? documentStore.runs[t.runId] : undefined;
  };
  const candidate = createMemo(() => run()?.candidates.find((c) => c.id === target()?.candidateId));
  const projectRoot = () =>
    documentStore.projectId ? getProject(documentStore.projectId)?.path : undefined;
  let reading = false;
  let disposed = false;
  onCleanup(() => (disposed = true));

  async function load() {
    if (reading || disposed) return;
    const t = target();
    const root = projectRoot();
    if (!t || !root) return;
    // Store objects can be updated in place; keep the requested IDs as values.
    const { runId, candidateId } = t;
    const isCurrent = () =>
      projectRoot() === root && target()?.runId === runId && target()?.candidateId === candidateId;
    reading = true;
    try {
      const log = await invoke<string>(IPC.ReadDocumentCandidateLog, {
        projectRoot: root,
        runId,
        candidateId,
      });
      if (disposed || !isCurrent()) return;
      const stuck =
        !!bodyRef && bodyRef.scrollTop + bodyRef.clientHeight >= bodyRef.scrollHeight - 8;
      setText(log);
      setError(null);
      if (stuck) requestAnimationFrame(() => bodyRef?.scrollTo({ top: bodyRef.scrollHeight }));
    } catch (err) {
      if (!disposed && isCurrent()) setError(errMessage(err));
    } finally {
      reading = false;
      // A target selected during the read must load even if it has finished polling.
      if (!disposed && !isCurrent()) void load();
    }
  }

  createEffect(
    on([() => target()?.runId, () => target()?.candidateId, projectRoot], () => {
      setText('');
      setError(null);
      if (!target()) return;
      void load();
      // Focus moves into the dialog as it opens, as in the app's other dialogs.
      requestAnimationFrame(() => closeRef?.focus());
    }),
  );

  createEffect(() => {
    if (!target() || candidate()?.status !== 'running') return;
    const timer = setInterval(() => void load(), LIVE_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <Dialog
      open={!!target()}
      onClose={() => openCandidateOutput(null)}
      width="min(760px, 92vw)"
      labelledBy={`${id}-label ${id}-agent`}
      describedBy={`${id}-instruction`}
    >
      <Show when={candidate()}>
        {(c) => (
          <div class="docws-output">
            <div class="docws-output-head">
              <span class="docws-candidate-label" id={`${id}-label`}>
                {c().label}
              </span>
              <span id={`${id}-agent`}>{c().agentName}</span>
              <Show when={c().model || c().effort}>
                <span class="docws-candidate-model">{modelLabel(c())}</span>
              </Show>
              <span class={`docws-badge docws-badge-${c().status}`}>{c().status}</span>
              <span class="docws-spacer" />
              <button
                ref={closeRef}
                type="button"
                class="docws-btn docws-btn-sm"
                onClick={() => openCandidateOutput(null)}
              >
                Close
              </button>
            </div>
            <div class="docws-run-instruction" id={`${id}-instruction`} title={run()?.instruction}>
              {run()?.instruction}
            </div>
            <Show when={c().error}>
              <div class="docws-error">{c().error}</div>
            </Show>
            <Show when={error()}>
              <div class="docws-error">{error()}</div>
            </Show>
            <pre class="docws-output-body" ref={bodyRef}>
              {text() || (c().status === 'running' ? 'Waiting for output…' : 'No output was kept.')}
            </pre>
          </div>
        )}
      </Show>
    </Dialog>
  );
}
