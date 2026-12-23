import {
  createSignal,
  createResource,
  For,
  Show,
  type JSX,
  type ResourceFetcherInfo,
} from 'solid-js';
import { CheckIcon, CloseIcon } from '../components/icons';
import {
  fetchMergeReadiness,
  mergeTask as mergeTaskRequest,
  closeTask as closeTaskRequest,
  ApiError,
  type MergeReadiness,
  type ReadinessCheck,
} from './api';

interface TaskActionsDialogProps {
  taskId: string | undefined;
  taskName: string;
  /** View-only devices see the readiness summary but cannot run either action. */
  canAct: boolean;
  onClose: () => void;
  onNeedsPairing: () => void;
  /** Fired after a successful merge or close so the list can drop the task. */
  onDone: () => void;
  /** Open on the close confirmation, as a Done card's Close does on the desktop. */
  startOnClose?: boolean;
  /** Leaves Finish for the cloud handoff dialog. */
  onContinueInCloud: () => void;
}

/** Where Finish opens: its main screen, or straight on the close confirmation. */
export type FinishStep = 'finish' | 'close';

const OVERALL_COPY: Record<string, { title: string; detail: string }> = {
  ready: { title: 'Ready to merge', detail: 'Known checks passed.' },
  attention: { title: 'Needs attention', detail: 'Review these before merging.' },
  blocked: { title: 'Not ready to merge', detail: 'Resolve blockers before continuing.' },
  checking: { title: 'Checking', detail: 'Waiting for merge status.' },
};

/** Per-status symbol factories: every readiness row calls one and builds its
 *  own DOM node. A shared JSX element at module level would be MOVED between
 *  `<For>` rows by Solid's reconciliation — with three rows, only the last row
 *  kept its icon. */
const SYMBOL: Record<ReadinessCheck['status'], () => JSX.Element> = {
  pass: () => <CheckIcon size={12} />,
  warning: () => '!',
  blocked: () => <CloseIcon size={12} />,
  checking: () => '…',
  neutral: () => '—',
};

function statusClass(status: ReadinessCheck['status'] | string): string {
  if (status === 'pass' || status === 'ready') return 'ok';
  if (status === 'blocked') return 'bad';
  if (status === 'warning' || status === 'attention' || status === 'checking') return 'warn';
  return 'neutral';
}

/**
 * The phone's Finish: the desktop's readiness checks shown read-only, then how
 * to merge, with Merge and Close in the footer as in desktop Finish.
 *
 * The checks are advisory here exactly as on the desktop — the panel never runs
 * verification or tests, it only reports what was already known. A blocked
 * verdict disables the merge button, but a warning does not: a phone user away
 * from their desk still has to be able to merge with eyes open.
 */
export function TaskActionsDialog(props: TaskActionsDialogProps) {
  // Finish itself, or the close confirmation that replaces it.
  // Read once, where the dialog opens. A view-only phone cannot close, so it
  // opens on Finish's pairing hint instead.
  // eslint-disable-next-line solid/reactivity
  const [closing, setClosing] = createSignal(!!props.startOnClose && props.canAct);
  const [squash, setSquash] = createSignal(false);
  const [cleanup, setCleanup] = createSignal(false);
  // Merged, but the desktop kept the task for work that closing it would delete.
  const [merged, setMerged] = createSignal(false);
  // What kept the task open after the merge or, once the desktop refused to close it, the work
  // that would be lost.
  const [closeWarnings, setCloseWarnings] = createSignal<string[]>([]);
  const [closeRefused, setCloseRefused] = createSignal(false);
  const [closeForce, setCloseForce] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');

  const errorText = (err: unknown) => (err instanceof ApiError ? err.message : String(err));

  const [readiness, { refetch: recheck }] = createResource(
    () => props.taskId,
    async (id, { value, refetching }: ResourceFetcherInfo<MergeReadiness>) => {
      try {
        return await fetchMergeReadiness(id);
      } catch (err) {
        if (!refetching || !value) throw err;
        // A failed recheck keeps the last checks, and the error of the merge that asked for it.
        setError((shown) => shown || errorText(err));
        return value;
      }
    },
  );
  // Reading an errored resource throws, so only read it once it has loaded.
  // A recheck leaves the previous checks on screen, so nothing jumps.
  const loaded = () =>
    readiness.state === 'ready' || readiness.state === 'refreshing' ? readiness() : undefined;
  function checkAgain() {
    setError('');
    void recheck();
  }

  const copy = () =>
    OVERALL_COPY[loaded()?.readiness.overall ?? 'checking'] ?? OVERALL_COPY.checking;
  const canMerge = () => loaded()?.canMerge === true;
  const setsAside = () => loaded()?.targetChanges === 'set-aside';
  const baseBranch = () => loaded()?.baseBranch || 'the base branch';
  const closeCopy = () => {
    const deleteBranch = loaded()?.deleteBranchOnClose;
    if (deleteBranch === true) {
      return 'This stops the agent and deletes its worktree and branch. Commits that are not merged are lost.';
    }
    if (deleteBranch === false) {
      return 'This stops the agent and removes its worktree. The branch is kept.';
    }
    return 'This stops the agent and removes its worktree.';
  };

  function startClose() {
    setError('');
    setCloseWarnings([]);
    setCloseForce(false);
    setClosing(true);
  }

  /**
   * Run an action. An action returning `false` means "handled, but the task is
   * still here" (e.g. the desktop refused a close that would lose work), so the
   * dialog stays open instead of navigating away.
   */
  async function run(action: () => Promise<boolean | undefined>) {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      if ((await action()) === false) return;
      setClosing(false);
      props.onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function confirmMerge() {
    const id = props.taskId;
    if (!id) return;
    // Read the signals now: inside the async callback they would be captured
    // outside the reactive scope, and the value sent could be stale.
    const options = { squash: squash(), cleanup: cleanup(), setAside: setsAside() };
    void run(async () => {
      try {
        const { kept } = await mergeTaskRequest(id, options);
        if (kept.length === 0) return true;
        // On to closing it, which names that work and asks.
        setMerged(true);
        setCloseWarnings(kept);
        setCloseForce(false);
        setClosing(true);
        return false;
      } catch (err) {
        // What stopped it may be new since the dialog opened, e.g. edits in the main checkout.
        void recheck();
        throw err;
      }
    });
  }

  function confirmClose() {
    const id = props.taskId;
    if (!id) return;
    const force = closeForce();
    void run(async () => {
      const { warnings } = await closeTaskRequest(id, force);
      if (warnings.length > 0) {
        // The desktop refused because closing would lose work. Stay on this step
        // and offer the explicit force option rather than closing silently. The
        // flag stays off: the user has to opt in, not merely retry.
        setCloseRefused(true);
        setCloseWarnings(warnings);
        return false;
      }
      setCloseForce(false);
      return true;
    });
  }

  return (
    <div class="mobile-dialog-backdrop" role="presentation">
      <div class="mobile-dialog" role="dialog" aria-modal="true" aria-label="Finish task">
        <Show when={!closing()}>
          <h2 class="mobile-dialog-title">Finish {props.taskName}</h2>

          <Show when={readiness.loading && !loaded()}>
            <p class="muted">Checking merge readiness…</p>
          </Show>
          <Show when={readiness.error}>
            <p class="mobile-error" role="alert">
              Could not check merge readiness.
            </p>
          </Show>

          <Show when={loaded()}>
            {(data) => (
              <section
                class={`mobile-readiness mobile-readiness-${statusClass(data().readiness.overall)}`}
              >
                <strong>{copy().title}</strong>
                <p class="muted">{copy().detail}</p>
                <ul class="mobile-readiness-list">
                  <For each={data().readiness.checks}>
                    {(check) => (
                      <li
                        class={`mobile-readiness-row mobile-readiness-${statusClass(check.status)}`}
                      >
                        <span class="mobile-readiness-symbol" aria-hidden="true">
                          {SYMBOL[check.status]()}
                        </span>
                        <span>
                          <strong>{check.label}</strong>
                          <span class="muted"> — {check.detail}</span>
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            )}
          </Show>

          <Show
            when={props.canAct}
            fallback={<p class="muted">Enable replies to merge or close tasks from this phone.</p>}
          >
            <section class="mobile-finish-merge" aria-label="Merge options">
              <h3>Merge into {baseBranch()}</h3>
              <label class="mobile-dialog-option">
                <input
                  type="checkbox"
                  checked={squash()}
                  onChange={(e) => setSquash(e.currentTarget.checked)}
                />
                Squash into one commit
              </label>
              <label class="mobile-dialog-option">
                <input
                  type="checkbox"
                  checked={cleanup()}
                  onChange={(e) => setCleanup(e.currentTarget.checked)}
                />
                Close the task and delete its worktree afterwards
              </label>
            </section>
            {/* Not in the footer: it hands the work on rather than finishing it. */}
            <button
              class="mobile-button"
              disabled={busy()}
              onClick={() => props.onContinueInCloud()}
            >
              Continue in cloud…
            </button>
          </Show>
          <Show when={error()}>
            <p class="mobile-error" role="alert">
              {error()}
            </p>
          </Show>

          <div class="mobile-dialog-actions mobile-finish-actions">
            <button class="mobile-button" disabled={busy()} onClick={() => props.onClose()}>
              {props.canAct ? 'Cancel' : 'Done'}
            </button>
            <Show
              when={props.canAct}
              fallback={
                <button class="mobile-button primary" onClick={() => props.onNeedsPairing()}>
                  Enable replies
                </button>
              }
            >
              <button class="mobile-button" disabled={busy()} onClick={startClose}>
                Close task…
              </button>
              {/* The user clears these changes at the desk, not in this dialog. */}
              <Show when={loaded()?.targetChanges === 'blocked'}>
                <button
                  class="mobile-button"
                  disabled={busy() || readiness.loading}
                  onClick={checkAgain}
                >
                  Check again
                </button>
              </Show>
              {/* A blocker disables it; the checks above say which. */}
              <button
                class="mobile-button primary"
                // A line of its own, so the row keeps its height as the label turns to "Merging…".
                classList={{ wide: setsAside() }}
                disabled={busy() || !canMerge() || readiness.loading}
                onClick={confirmMerge}
              >
                {busy() ? 'Merging…' : setsAside() ? 'Set aside and merge' : 'Merge'}
              </button>
            </Show>
          </div>
        </Show>

        <Show when={closing()}>
          <h2 class="mobile-dialog-title">Close {props.taskName}?</h2>
          <Show when={merged()}>
            <p role="status">Merged into {baseBranch()}. The task is still open.</p>
          </Show>
          <p class="muted">{closeCopy()}</p>
          <Show when={error()}>
            <p class="mobile-error" role="alert">
              {error()}
            </p>
          </Show>
          <Show when={closeWarnings().length > 0}>
            <div class="mobile-error" role="alert">
              <p>{closeRefused() ? 'Closing would lose work:' : 'Why it is still open:'}</p>
              <ul>
                <For each={closeWarnings()}>{(warning) => <li>{warning}</li>}</For>
              </ul>
            </div>
            <label class="mobile-dialog-option">
              <input
                type="checkbox"
                checked={closeForce()}
                onChange={(e) => setCloseForce(e.currentTarget.checked)}
              />
              Close anyway and discard any work listed above
            </label>
          </Show>
          <div class="mobile-dialog-actions">
            {/* Back to Finish, unless that is done; a failed close's error belongs to this step
                only. */}
            <button
              class="mobile-button"
              disabled={busy()}
              onClick={() => {
                if (merged()) return props.onDone();
                setError('');
                setClosing(false);
              }}
            >
              {merged() ? 'Keep open' : 'Cancel'}
            </button>
            <button class="mobile-button primary" disabled={busy()} onClick={confirmClose}>
              {busy() ? 'Closing…' : 'Close task'}
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
}
