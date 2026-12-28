import { createSignal, Show } from 'solid-js';
import { errMessage } from '../lib/log';
import { MAX_BABYSIT_ATTEMPTS } from '../lib/pr-babysit';
import { showNotification } from '../store/store';
import {
  babysitAgentBlocker,
  getPrBabysit,
  prBabysitStatus,
  startPrBabysit,
  stopPrBabysit,
} from '../store/pr-babysit';
import { EyeIcon } from './icons';

/** The eye filled in, with the outline and size of `EyeIcon`: the state shows in the
 *  shape too, not only in the fill, and nothing moves. */
function WatchingIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path
        fill-rule="evenodd"
        d="M8 2c1.981 0 3.671.992 4.933 2.078 1.27 1.091 2.187 2.345 2.637 3.023a1.62 1.62 0 0 1 0 1.798c-.45.678-1.367 1.932-2.637 3.023C11.67 13.008 9.981 14 8 14c-1.981 0-3.671-.992-4.933-2.078C1.797 10.83.88 9.576.43 8.898a1.62 1.62 0 0 1 0-1.798c.45-.677 1.367-1.931 2.637-3.022C4.33 2.992 6.019 2 8 2ZM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
      />
    </svg>
  );
}

/** Toggles automatic hand-off of the PR's CI failures, conflicts and trusted review
 *  comments to the task's agent.
 *  `class` sets the look, so board cards can show it as one of their chips. */
export function BabysitButton(props: { taskId: string; class?: string }) {
  const [busy, setBusy] = createSignal(false);
  const on = () => getPrBabysit(props.taskId) !== undefined;
  const title = () => {
    const attempts = getPrBabysit(props.taskId)?.attempts ?? 0;
    return on()
      ? `Babysitting: CI failures, conflicts and review comments from people who can push to the repository go to the agent automatically (${attempts}/${MAX_BABYSIT_ATTEMPTS} fix attempts used). ${prBabysitStatus(props.taskId) ?? ''}. Click to stop.`
      : 'Send CI failures, conflicts and review comments from people who can push to the repository to the agent automatically until the pull request is merged';
  };
  const toggle = async () => {
    if (on()) {
      stopPrBabysit(props.taskId);
      return;
    }
    setBusy(true);
    try {
      if (await startPrBabysit(props.taskId)) {
        // A busy agent frees up by itself; other holds need the user, so name them now.
        const blocker = babysitAgentBlocker(props.taskId);
        showNotification(
          blocker && blocker !== 'The agent is busy'
            ? `Babysitting, but failures wait until this clears: ${blocker}.`
            : 'Babysitting: CI failures, conflicts and trusted review comments will go to the agent automatically.',
        );
      }
    } catch (err) {
      showNotification(`Could not start babysitting: ${errMessage(err)}`, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      class={`${props.class ?? 'task-pr-merge'} task-pr-babysit`}
      aria-pressed={on()}
      aria-busy={busy()}
      disabled={busy()}
      onClick={() => void toggle()}
      title={title()}
    >
      <Show when={on()} fallback={<EyeIcon size={12} />}>
        <WatchingIcon />
      </Show>
      Babysit
    </button>
  );
}
