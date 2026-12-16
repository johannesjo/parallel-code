import { createMemo, createEffect, createSignal, onCleanup, Show } from 'solid-js';
import {
  store,
  getMergedTasksTodayCount,
  toggleHelpDialog,
  openThinkingSpace,
  setWorkspaceToolsCollapsed,
  hasAnyCoordinatorTask,
  startMCPStatusPolling,
  stopMCPStatusPolling,
} from '../store/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { theme } from '../lib/theme';
import { alt, mod } from '../lib/platform';
import { ContributeDialog } from './ContributeDialog';
import { OpenedFilesDialog } from '../documents/OpenedFilesDialog';
import { openedFiles } from '../store/projects';
import { FeatureHint } from './FeatureHint';
import {
  ChevronDownAltIcon,
  DocumentIcon,
  GitPullRequestIcon,
  IdeaIcon,
  KeyboardIcon,
  PhoneIcon,
} from './icons';

const REPO_URL = 'https://github.com/johannesjo/parallel-code';
/** Merges in a day that show the app is earning its keep, so asking for a star is fair. */
const STAR_HINT_MIN_MERGES = 3;

/** Compact utilities and optional activity totals, shared by every theme. */
export function SidebarFooter(props: { onConnectPhone: () => void }) {
  const [clock, setClock] = createSignal(Date.now());
  const [showContribute, setShowContribute] = createSignal(false);
  const [showOpenedFiles, setShowOpenedFiles] = createSignal(false);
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

      <div class="sidebar-footer-tools">
        <h2 class="sidebar-footer-heading">
          <button
            type="button"
            class="projects-toggle sidebar-footer-toggle"
            onClick={() => setWorkspaceToolsCollapsed(!store.workspaceToolsCollapsed)}
            aria-expanded={!store.workspaceToolsCollapsed}
            aria-controls="sidebar-workspace-tools"
            title={
              store.workspaceToolsCollapsed ? 'Expand workspace tools' : 'Collapse workspace tools'
            }
          >
            <ChevronDownAltIcon size={16} />
            <span>Workspace</span>
            {/* The Phone access row shows this while it is in view. */}
            <Show when={store.workspaceToolsCollapsed && phoneConnected()}>
              <span
                class="sidebar-footer-connected-dot"
                role="img"
                aria-label="Phone connected"
                title="Phone connected"
              />
            </Show>
          </button>
        </h2>
        <div
          class="projects-collapser"
          classList={{ 'is-collapsed': store.workspaceToolsCollapsed }}
          inert={store.workspaceToolsCollapsed}
        >
          <div class="projects-clip">
            <div id="sidebar-workspace-tools" class="sidebar-footer-actions">
              <button
                onClick={() => props.onConnectPhone()}
                title={
                  phoneConnected()
                    ? 'Phone connected: manage remote access'
                    : 'Connect a phone for remote access'
                }
                type="button"
                class="sidebar-footer-action"
                aria-label={
                  phoneConnected() ? 'Phone connected: manage remote access' : 'Connect phone'
                }
              >
                <PhoneIcon size={14} />
                <span>Phone access</span>
                <Show when={phoneConnected()}>
                  <span class="sidebar-footer-connected-dot" aria-hidden="true" />
                </Show>
              </button>
              <button
                onClick={() => openThinkingSpace('list')}
                title={`Thinking tours: write an idea out card by card (${mod}+Shift+K for a new one)`}
                type="button"
                class="sidebar-footer-action"
              >
                <IdeaIcon size={14} />
                Thinking
              </button>
              <Show when={store.documentWorkspacesEnabled && openedFiles().length > 0}>
                <button
                  onClick={() => setShowOpenedFiles(true)}
                  title="Files: Markdown and HTML files you opened from a task and kept"
                  type="button"
                  class="sidebar-footer-action"
                >
                  <DocumentIcon size={14} />
                  Files
                </button>
              </Show>
              <button
                onClick={() => setShowContribute(true)}
                title="Contribute to Parallel Code: pick an upstream issue and work on it as a task"
                type="button"
                class="sidebar-footer-action"
              >
                <GitPullRequestIcon size={14} />
                Contribute
              </button>

              <Show when={store.showSidebarTips}>
                <button
                  type="button"
                  class="sidebar-footer-action sidebar-footer-shortcuts"
                  onClick={() => toggleHelpDialog(true)}
                  title={`Keyboard shortcuts (${mod}+/). Switch panels with ${alt}+Arrows.`}
                >
                  <span class="sidebar-footer-action-label">
                    <KeyboardIcon size={14} />
                    Shortcuts
                  </span>
                  <kbd>{mod} /</kbd>
                </button>
              </Show>
            </div>
          </div>
        </div>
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
      <OpenedFilesDialog open={showOpenedFiles()} onClose={() => setShowOpenedFiles(false)} />
    </div>
  );
}
