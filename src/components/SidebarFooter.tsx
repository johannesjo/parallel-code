import { createMemo, createEffect, createSignal, onCleanup, Show } from 'solid-js';
import {
  store,
  getMergedTasksTodayCount,
  toggleHelpDialog,
  openThinkingSpace,
  hasAnyCoordinatorTask,
  startMCPStatusPolling,
  stopMCPStatusPolling,
} from '../store/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { theme } from '../lib/theme';
import { alt, mod } from '../lib/platform';
import { MoreMenu } from './chat/MoreMenu';
import { ConnectPhoneModal } from './ConnectPhoneModal';
import { ContributeDialog } from './ContributeDialog';
import { FeatureHint } from './FeatureHint';
import { GitPullRequestIcon, KeyboardIcon, PhoneIcon, QuestionIcon, ThinkingIcon } from './icons';

const REPO_URL = 'https://github.com/johannesjo/parallel-code';
/** Merges in a day that show the app is earning its keep, so asking for a star is fair. */
const STAR_HINT_MIN_MERGES = 3;

/** The app's own tools as icons, and what was merged today. */
export function SidebarFooter() {
  const [clock, setClock] = createSignal(Date.now());
  const [showContribute, setShowContribute] = createSignal(false);
  const [showConnectPhone, setShowConnectPhone] = createSignal(false);
  const dayTimer = setInterval(() => setClock(Date.now()), 60_000);
  onCleanup(() => clearInterval(dayTimer));
  const mergedTasksToday = createMemo(() => {
    clock();
    return getMergedTasksTodayCount();
  });
  const hasCoordinator = createMemo(() => hasAnyCoordinatorTask());
  const phoneConnected = () =>
    store.remoteAccess.enabled && store.remoteAccess.connectedClients > 0;

  createEffect(() => {
    if (hasCoordinator()) {
      startMCPStatusPolling();
    } else {
      stopMCPStatusPolling();
    }
  });

  onCleanup(() => stopMCPStatusPolling());

  const mcpOk = () => store.mcpStatus.running;
  let mergedStat: HTMLSpanElement | undefined;

  return (
    <div class="sidebar-footer">
      <Show when={hasCoordinator()}>
        <div class="sidebar-footer-connection">
          <span
            class="sidebar-footer-dot"
            style={{ background: mcpOk() ? theme.success : theme.error }}
          />
          <span>MCP {mcpOk() ? 'Connected' : 'Disconnected'}</span>
        </div>
      </Show>

      <div class="sidebar-footer-row">
        <button
          type="button"
          class="sidebar-footer-action"
          aria-label={phoneConnected() ? 'Connect phone: connected' : 'Connect phone'}
          title={
            phoneConnected()
              ? 'Phone connected: manage remote access'
              : 'Connect a phone for remote access'
          }
          onClick={() => setShowConnectPhone(true)}
        >
          <PhoneIcon size={16} />
          <Show when={phoneConnected()}>
            <span class="sidebar-footer-dot sidebar-footer-connected" aria-hidden="true" />
          </Show>
        </button>
        <button
          type="button"
          class="sidebar-footer-action"
          aria-label="Thinking"
          title={`Thinking tours: write an idea out card by card (${mod}+Shift+K for a new one)`}
          onClick={() => openThinkingSpace('list')}
        >
          <ThinkingIcon size={16} />
        </button>
        <MoreMenu
          iconOnly
          class="sidebar-footer-action"
          label="Help"
          icon={<QuestionIcon size={16} />}
          items={[
            {
              label: 'Keyboard shortcuts',
              hint: `${mod}+/`,
              title: `Switch panels with ${alt}+Arrows`,
              icon: <KeyboardIcon size={14} />,
              run: () => toggleHelpDialog(true),
            },
            {
              label: 'Contribute…',
              title: 'Pick an upstream issue and work on it as a task',
              icon: <GitPullRequestIcon size={14} />,
              run: () => setShowContribute(true),
            },
          ]}
        />
        <Show when={store.showSidebarProgress && mergedTasksToday() > 0}>
          <span
            ref={mergedStat}
            class="sidebar-footer-stat"
            title="Local task merges and tracked pull requests merged today"
          >
            {mergedTasksToday()} merged today
          </span>
        </Show>
      </div>
      {/* Asked once, after a productive day, not on a timer. */}
      <FeatureHint
        id="github-star"
        when={store.showSidebarProgress && mergedTasksToday() >= STAR_HINT_MIN_MERGES}
        anchor={() => mergedStat}
        title="A productive day"
        actions={[
          {
            label: 'Star on GitHub',
            run: () => void invoke(IPC.ShellOpenExternal, { url: REPO_URL }),
          },
        ]}
        dismissLabel="No thanks"
      >
        If Parallel Code is saving you time, a star on GitHub helps other developers find it.
      </FeatureHint>
      <ConnectPhoneModal open={showConnectPhone()} onClose={() => setShowConnectPhone(false)} />
      <ContributeDialog open={showContribute()} onClose={() => setShowContribute(false)} />
    </div>
  );
}
