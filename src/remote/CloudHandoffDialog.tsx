import { createResource, createSignal, Show } from 'solid-js';
import { uncommittedLabel } from '../../electron/shared/uncommitted-work';
import type { RemoteCloudHandoff } from '../../electron/remote/protocol';
import { ApiError, fetchCloudHandoff, startCloudHandoff } from './api';

/** Matches the desktop route's cap: the prompt becomes one command-line argument. */
const MAX_PROMPT_CHARS = 8_000;

function errorText(err: unknown): string {
  // Desktops from before this route refuse the unknown paired-token path with 403.
  if (err instanceof ApiError && (err.status === 403 || err.status === 404))
    return 'Update Parallel Code on your computer to continue in the cloud from here.';
  return err instanceof Error ? err.message : String(err);
}

/**
 * Phone-side "Continue in cloud": the desktop's default prompt in an editable field,
 * and the same push-first option. The desktop pushes, then runs the cloud session in a
 * terminal of the task; the phone cannot show that terminal, so it says where to follow it.
 */
export function CloudHandoffDialog(props: { taskId: string; onClose: () => void }) {
  const [handoff, { refetch }] = createResource(
    () => props.taskId,
    // A reload that fails keeps the facts the form was built from, and the form
    // with them, so the user can try again; the failed start says what went wrong.
    async (id, { value, refetching }): Promise<RemoteCloudHandoff> => {
      try {
        return await fetchCloudHandoff(id);
      } catch (err) {
        if (refetching && value) return value;
        throw err;
      }
    },
  );
  const [text, setText] = createSignal<string>();
  const [push, setPush] = createSignal(true);
  // Undefined until the user picks: the desktop's default, which leaves new files out.
  const [commitChoice, setCommit] = createSignal<boolean>();
  const [busy, setBusy] = createSignal(false);
  const [started, setStarted] = createSignal(false);
  const [error, setError] = createSignal('');
  // Reading an errored resource throws, so only read it once it has loaded. A
  // reload keeps the form up, as it was, until the new facts arrive.
  const loaded = () =>
    handoff.state === 'ready' || handoff.state === 'refreshing' ? handoff.latest : undefined;
  const ready = () => {
    const value = loaded();
    return value?.available ? value : undefined;
  };
  const unavailable = () => {
    const value = loaded();
    return value && !value.available ? value.reason : undefined;
  };
  /** Uncommitted changes the push would leave behind unless committed first. */
  const uncommitted = () => {
    const info = ready();
    return info?.canPush && push() && info.uncommitted?.count ? info.uncommitted : undefined;
  };
  const commit = () => commitChoice() ?? (ready()?.uncommitted?.untracked ?? 0) === 0;
  // Until the user edits it, the prompt says whether the uncommitted changes stay behind.
  const prompt = () => {
    const edited = text();
    if (edited !== undefined) return edited;
    const info = ready();
    if (!info) return '';
    if (!info.prompts || !info.uncommitted?.count) return info.prompt;
    return uncommitted() && commit() ? info.prompts.committing : info.prompts.leavingBehind;
  };

  async function start() {
    const info = ready();
    if (!info) return;
    setBusy(true);
    setError('');
    try {
      await startCloudHandoff(props.taskId, {
        prompt: prompt(),
        push: info.canPush && push(),
        commit: !!uncommitted() && commit(),
      });
      setStarted(true);
    } catch (err) {
      setError(errorText(err));
      // The desktop may have found new files, or committed after all: show what is
      // there now, with the commit back on its default, which leaves new files out.
      setCommit(undefined);
      void refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="mobile-dialog-backdrop" role="presentation">
      <div class="mobile-dialog" role="dialog" aria-modal="true" aria-label="Continue in cloud">
        <h2 class="mobile-dialog-title">Continue in cloud</h2>
        <Show when={handoff.state === 'pending'}>
          <p class="muted">Checking the task…</p>
        </Show>
        <Show when={handoff.error}>
          <p class="mobile-error" role="alert">
            {errorText(handoff.error)}
          </p>
        </Show>
        <Show when={unavailable()}>{(reason) => <p class="muted">{reason()}</p>}</Show>
        <Show when={started()}>
          <p>
            The cloud session is starting on your computer. Follow it in the Claude app or on
            claude.ai/code. The local agent keeps running.
          </p>
        </Show>
        <Show when={!started() && ready()}>
          {(info) => (
            <>
              <p class="muted">
                Starts a Claude Code session on claude.ai from {info().branchName}. When it clones
                from GitHub, only pushed commits reach it. Without a remote or the Claude GitHub
                App, Claude Code uploads the local repository instead, including uncommitted changes
                to tracked files. The local agent keeps running.
              </p>
              <textarea
                class="mobile-input"
                rows={6}
                maxlength={MAX_PROMPT_CHARS}
                aria-label="Prompt for the cloud session"
                value={prompt()}
                disabled={busy()}
                onInput={(e) => setText(e.currentTarget.value)}
              />
              <Show when={info().canPush}>
                <label class="mobile-dialog-option">
                  <input
                    type="checkbox"
                    checked={push()}
                    disabled={busy()}
                    onChange={(e) => setPush(e.currentTarget.checked)}
                  />
                  Push {info().branchName} to origin first
                </label>
              </Show>
              <Show when={uncommitted()}>
                {(changes) => (
                  <label class="mobile-dialog-option">
                    <input
                      type="checkbox"
                      checked={commit()}
                      disabled={busy()}
                      onChange={(e) => setCommit(e.currentTarget.checked)}
                    />
                    Commit {uncommittedLabel(changes())} first
                  </label>
                )}
              </Show>
              <Show when={info().sessionUrl}>
                {(url) => (
                  <p class="muted">
                    <a href={url()} target="_blank" rel="noopener noreferrer">
                      Open the last cloud session
                    </a>
                  </p>
                )}
              </Show>
            </>
          )}
        </Show>
        <Show when={error()}>
          <p class="mobile-error" role="alert">
            {error()}
          </p>
        </Show>
        <div class="mobile-dialog-actions">
          <button class="mobile-button" disabled={busy()} onClick={() => props.onClose()}>
            {started() ? 'Done' : 'Cancel'}
          </button>
          <Show when={!started() && ready()}>
            <button
              class="mobile-button primary"
              disabled={busy() || handoff.state === 'refreshing' || !prompt().trim()}
              onClick={() => void start()}
            >
              {busy() ? 'Starting…' : 'Start cloud session'}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
