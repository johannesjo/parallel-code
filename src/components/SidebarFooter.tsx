import { createMemo, createEffect, createSignal, onCleanup, Show } from 'solid-js';
import {
  store,
  getMergedTasksTodayCount,
  toggleHelpDialog,
  toggleArena,
  openThinkingSpace,
  hasAnyCoordinatorTask,
  startMCPStatusPolling,
  stopMCPStatusPolling,
} from '../store/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { theme } from '../lib/theme';
import { alt, mod } from '../lib/platform';
import { ContributeDialog } from './ContributeDialog';
import { FeatureHint } from './FeatureHint';
import { MoreMenu, type MoreMenuItem } from './chat/MoreMenu';
import {
  GitPullRequestIcon,
  IdeaIcon,
  KebabIcon,
  KeyboardIcon,
  OrbitIcon,
  PhoneIcon,
  ScrambleIcon,
} from './icons';
import { openVisualizationsStopped, toggleVisualizations } from '../store/visualizations';

const REPO_URL = 'https://github.com/johannesjo/parallel-code';
/** Merges in a day that show the app is earning its keep, so asking for a star is fair. */
const STAR_HINT_MIN_MERGES = 3;

/** Compact utilities and optional activity totals, shared by every theme. */
export function SidebarFooter(props: { onConnectPhone: () => void }) {
  const [clock, setClock] = createSignal(Date.now());
  const [showContribute, setShowContribute] = createSignal(false);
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

  const menuItems = (): MoreMenuItem[] => [
    {
      label: 'Phone access',
      icon: <PhoneIcon size={14} />,
      title: phoneConnected()
        ? 'Phone connected: manage remote access'
        : 'Connect a phone for remote access',
      run: () => props.onConnectPhone(),
    },
    {
      label: 'Arena',
      icon: <ScrambleIcon size={14} />,
      title: 'Arena: run two agents on the same prompt and compare',
      run: () => toggleArena(true),
    },
    {
      label: 'Visualizations',
      icon: <OrbitIcon size={14} />,
      title:
        'Visualizations: watch your agents’ work as a live map, or build your own view. Shift-click opens it without running the page.',
      // Shift is the way back in when a page closes the view as soon as it runs.
      run: (event) => (event?.shiftKey ? openVisualizationsStopped() : toggleVisualizations(true)),
    },
    {
      label: 'Thinking',
      icon: <IdeaIcon size={14} />,
      title: `Thinking tours: write an idea out card by card (${mod}+Shift+K for a new one)`,
      run: () => openThinkingSpace('list'),
    },
    {
      label: 'Contribute',
      icon: <GitPullRequestIcon size={14} />,
      title: 'Contribute to Parallel Code: pick an upstream issue and work on it as a task',
      run: () => setShowContribute(true),
    },
    ...(store.showSidebarTips
      ? [
          {
            label: 'Shortcuts',
            icon: <KeyboardIcon size={14} />,
            title: `Keyboard shortcuts (${mod}+/). Switch panels with ${alt}+Arrows.`,
            hint: `${mod} /`,
            run: () => toggleHelpDialog(true),
          },
        ]
      : []),
  ];

  const mcpOk = () => store.mcpStatus.running;
  let mergedStat: HTMLDivElement | undefined;

  return (
    <div class="sidebar-footer">
      <Show when={hasCoordinator()}>
        <div class="sidebar-footer-connection">
          <div
            style={{
              width: '8px',
              height: '8px',
              'border-radius': '50%',
              background: mcpOk() ? theme.success : theme.error,
              'flex-shrink': '0',
            }}
          />
          <span>MCP {mcpOk() ? 'Connected' : 'Disconnected'}</span>
        </div>
      </Show>

      <div class="sidebar-footer-header">
        <h2 class="sidebar-footer-heading">Workspace</h2>
        <Show when={phoneConnected()}>
          <span
            class="sidebar-footer-connected-dot"
            role="img"
            aria-label="Phone connected"
            title="Phone connected"
          />
        </Show>
        <MoreMenu
          items={menuItems()}
          label="Workspace actions"
          icon={<KebabIcon size={14} />}
          iconOnly
          class="sidebar-footer-menu"
        />
      </div>

      <Show when={store.showSidebarProgress && mergedTasksToday() > 0}>
        <div class="sidebar-footer-progress">
          <div
            ref={mergedStat}
            class="sidebar-footer-stat"
            title="Local task merges and tracked PRs merged today"
          >
            <span>Merged today</span>
            <strong>{mergedTasksToday()}</strong>
          </div>
        </div>
      </Show>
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
      <ContributeDialog open={showContribute()} onClose={() => setShowContribute(false)} />
    </div>
  );
}
