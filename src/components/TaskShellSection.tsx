import { Show, For, createSignal, createEffect, onCleanup, onMount, untrack } from 'solid-js';
import { createStore } from 'solid-js/store';
import {
  store,
  getProject,
  dockerImageOf,
  dockerMountsWorktreeParent,
  runsInDocker,
  spawnShellForTask,
  runBookmarkInTask,
  closeShell,
  markAgentOutput,
  clearAgentActivity,
  refreshTaskStatus,
  registerFocusFn,
  unregisterFocusFn,
  setActiveTask,
  setTaskFocusedPanel,
  shellPanelId,
  isPanelFocused,
  isPanelFocusedPrefix,
  getTaskShellLayout,
  setTaskShellAutoLayout,
  isTaskSectionCollapsed,
  setTaskSectionCollapsed,
} from '../store/store';
import { stageTaskPrompt } from '../store/staged-prompt';
import { TerminalView } from './TerminalView';
import { fileLinkMenu, type ChangesLink } from './file-link-menu';
import { findBareFile } from '../lib/find-bare-file';
import { createMarkdownViewer } from './MarkdownViewerDialog';
import { createImageViewer } from './ImageViewer';
import { imageDestinationForTask } from './send-image-to-agent';
import { editAsDocument } from '../documents/store';
import { CloseIcon, SendIcon, TerminalSmallIcon } from './icons';
import { SectionCollapseToggle } from './SectionCollapseToggle';
import { terminalOutputPrompt } from '../lib/terminal-output-prompt';
import { AddCommandBookmark } from './AddCommandBookmark';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { mod } from '../lib/platform';
import {
  extractLabel,
  consumePendingShellCommand,
  consumePendingShellLaunch,
} from '../lib/bookmarks';
import {
  consumePendingSetupScript,
  noteSetupShellExit,
  setupShellState,
  worktreeScriptEnv,
} from '../store/worktree-setup';
import { consumePendingRunScript, noteRunShellExit, runShellInfo } from '../store/runs';
import { shellBadge, type ShellBadge } from './shell-badge';
import { toolbarBtnStyle } from './shell-toolbar-style';
import { TaskRunButtons } from './TaskRunButtons';
import { autoShellLayout, shellColumns } from '../lib/shellLayout';
import { ShellLayoutMenu } from './ShellLayoutMenu';
import type { Task } from '../store/types';

function badgeColor(badge: ShellBadge): string {
  if (badge.tone === 'error') return theme.error;
  return badge.tone === 'success' ? theme.success : theme.fgMuted;
}

interface TaskShellSectionProps {
  task: Task;
  isActive: boolean;
  /** Opens a worktree-relative file in the task's side panel. */
  onOpenInSidePanel?: (relativePath: string) => void;
  /** The task's changed files, which links open in the changes dialog. */
  changes?: ChangesLink;
}

/** Smallest height the shell section can show without clipping its open
 *  terminals; its cell must never be sized below this. Focus mode's floor is
 *  `max(200px, 33vh)`, so 200 is the part a pixel floor can promise. A
 *  user-collapsed section shows the 35px toolbar alone, like the empty state. */
export function shellSectionMinHeight(task: Task): number {
  if (
    task.shellAgentIds.length === 0 ||
    store.taskSplitMode[task.id] ||
    isTaskSectionCollapsed(task.id, 'shell-section')
  ) {
    return 35;
  }
  return store.focusMode ? 200 : 140;
}

export function TaskShellSection(props: TaskShellSectionProps) {
  const [shellToolbarIdx, setShellToolbarIdx] = createSignal(0);
  const [shellToolbarFocused, setShellToolbarFocused] = createSignal(false);
  const [shellExits, setShellExits] = createStore<
    Record<string, { exitCode: number | null; signal: string | null }>
  >({});
  let shellToolbarEl: HTMLDivElement | undefined;
  let sectionEl: HTMLDivElement | undefined;
  const [sectionWidth, setSectionWidth] = createSignal(0);

  const projectBookmarks = () => getProject(props.task.projectId)?.terminalBookmarks ?? [];
  const setupEnv = () =>
    worktreeScriptEnv({
      projectRoot: getProject(props.task.projectId)?.path ?? '',
      worktreePath: props.task.worktreePath,
      branchName: props.task.branchName,
    });

  // Reactively register shell-toolbar:N focus fns
  createEffect(() => {
    const id = props.task.id;
    const count = 1 + projectBookmarks().length;
    if (shellToolbarIdx() >= count) {
      setShellToolbarIdx(count - 1);
    }
    for (let n = 0; n < count; n++) {
      const idx = n;
      registerFocusFn(`${id}:shell-toolbar:${idx}`, () => {
        setShellToolbarIdx(idx);
        shellToolbarEl?.focus();
      });
    }
    onCleanup(() => {
      for (let i = 0; i < count; i++) {
        unregisterFocusFn(`${id}:shell-toolbar:${i}`);
      }
    });
  });

  const hasShell = () => props.task.shellAgentIds.length > 0;
  const shellCount = () => props.task.shellAgentIds.length;
  // Per-task user collapse (persisted under panelUserSize; see ui.ts). It
  // hides the terminals row independently of the empty state above, leaving
  // only the 35px toolbar row.
  const shellCollapsed = () => isTaskSectionCollapsed(props.task.id, 'shell-section');
  // Dispatching a bookmark from the collapsed toolbar must reveal where it
  // runs: the reuse path writes into an existing shell without spawning, so
  // addShellToTask never sees it and the command would run out of sight.
  // Spawning paths are revealed by addShellToTask before the terminal mounts.
  const runBookmark = (command: string) => {
    if (shellCollapsed()) setTaskSectionCollapsed(props.task.id, 'shell-section', false);
    runBookmarkInTask(props.task.id, command);
  };

  // Fallback for a direct shell-list change: spawning paths already reveal the
  // section in addShellToTask before the terminal mounts, so the first growth
  // past what the user collapsed only re-expands if some other path pushed a
  // shell. They can collapse again if they want it hidden. All shells closing
  // while collapsed (e.g. the last one exits on its own) clears the flag too,
  // so a shell opened later never starts hidden behind a stale collapse.
  let previousShellCount = untrack(() => props.task.shellAgentIds.length);
  createEffect(() => {
    const count = shellCount();
    untrack(() => {
      if (count > previousShellCount && shellCollapsed()) {
        setTaskSectionCollapsed(props.task.id, 'shell-section', false);
      }
      if (count === 0 && shellCollapsed()) {
        setTaskSectionCollapsed(props.task.id, 'shell-section', false);
      }
      previousShellCount = count;
    });
  });

  const layout = () => getTaskShellLayout(props.task.id);
  const cols = () => shellColumns(layout(), shellCount());

  onMount(() => {
    if (!sectionEl) return;
    const ro = new ResizeObserver((entries) => {
      setSectionWidth(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(sectionEl);
    setSectionWidth(sectionEl.clientWidth);
    onCleanup(() => ro.disconnect());
  });

  // The size-based pick lives in the store so keyboard navigation (focus.ts)
  // walks the same rows the user sees.
  createEffect(() => {
    const width = sectionWidth();
    if (width <= 0) return;
    const id = props.task.id;
    const prev = untrack(() => store.taskShellAutoLayout[id]);
    const split = !!store.taskSplitMode[id];
    setTaskShellAutoLayout(id, autoShellLayout({ width, count: shellCount(), split, prev }));
  });

  // Intrinsic height the flex-first panel tree will size this panel to when
  // it isn't pinned. Empty state collapses to the 35 px toolbar. With agents
  // we pick 140 px as the natural default so the panel stays dragable down to
  // a useful "small terminal" state; focus mode scales up so the terminal has
  // room when it takes over the screen.
  //
  // In split mode this section is the right-column flex absorber. Enforcing a
  // min-height on the inner there would overflow the wrapper when steps grow
  // and compress the absorber, and xterm fits the inner — so the bottom of
  // the terminal output gets clipped by the wrapper's overflow:hidden. Fall
  // back to 0 in that case and let the wrapper's allocated size drive xterm.
  const intrinsicHeight = () => {
    if (!hasShell() || shellCollapsed()) return '35px';
    if (store.taskSplitMode[props.task.id]) return '0';
    if (store.focusMode) return 'max(200px, 33vh)';
    return '140px';
  };

  const markdownViewer = createMarkdownViewer(() => props.task.id);
  const imageViewer = createImageViewer();

  return (
    <div
      ref={sectionEl}
      style={{
        // `height: 100%` fills the wrapper when flex assigns one (absorber in
        // split-right); `min-height` provides the content size otherwise so
        // `flex: 0 0 auto` can pick a sensible default.
        height: '100%',
        'min-height': intrinsicHeight(),
        display: 'flex',
        'flex-direction': 'column',
        background: 'transparent',
      }}
    >
      {/* The collapse toggle and the layout menu sit outside the scrolling toolbar so many bookmarks can't push them out of reach. The 5px inset matches the toolbar panel's own left padding, so the chevron aligns with the buttons. */}
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          'flex-shrink': '0',
          gap: '4px',
          // Only the toggle row needs the inset; without shells nothing sits
          // left of the toolbar, so it keeps main's flush alignment.
          'padding-left': hasShell() ? '5px' : undefined,
        }}
      >
        {/* Nothing to collapse without shells: hiding the toggle keeps a
            no-shell task from ever writing the persisted flag (which would
            otherwise hide shells that only exist after the flag was set). */}
        <Show when={hasShell()}>
          <SectionCollapseToggle
            collapsed={shellCollapsed}
            controlsId={`${props.task.id}-shell-body`}
            showLabel="Show shell terminals"
            hideLabel="Hide shell terminals"
            onToggle={() =>
              setTaskSectionCollapsed(props.task.id, 'shell-section', !shellCollapsed())
            }
          />
        </Show>
        <div
          ref={(el) => {
            shellToolbarEl = el;
          }}
          class="focusable-panel shell-toolbar-panel"
          data-panel-focused={
            isPanelFocusedPrefix(props.task.id, 'shell-toolbar:') ? 'true' : 'false'
          }
          tabIndex={0}
          onClick={() => setTaskFocusedPanel(props.task.id, `shell-toolbar:${shellToolbarIdx()}`)}
          onFocus={() => setShellToolbarFocused(true)}
          onBlur={() => setShellToolbarFocused(false)}
          onKeyDown={(e) => {
            if (e.altKey || e.target !== e.currentTarget) return;
            const itemCount = 1 + projectBookmarks().length;
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              const next = Math.min(itemCount - 1, shellToolbarIdx() + 1);
              setShellToolbarIdx(next);
              setTaskFocusedPanel(props.task.id, `shell-toolbar:${next}`);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              const next = Math.max(0, shellToolbarIdx() - 1);
              setShellToolbarIdx(next);
              setTaskFocusedPanel(props.task.id, `shell-toolbar:${next}`);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const idx = shellToolbarIdx();
              if (idx === 0) {
                spawnShellForTask(props.task.id);
              } else {
                const bm = projectBookmarks()[idx - 1];
                if (bm) runBookmark(bm.command);
              }
            }
          }}
          style={{
            flex: '1',
            'min-width': '0',
            height: '35px',
            'min-height': '35px',
            display: 'flex',
            'align-items': 'center',
            padding: '4px 5px',
            background: 'transparent',
            'box-sizing': 'border-box',
            gap: '4px',
            'overflow-x': 'auto',
            'overflow-y': 'hidden',
            outline: 'none',
          }}
        >
          <button
            class="shell-toolbar-button"
            onClick={(e) => {
              e.stopPropagation();
              setActiveTask(props.task.id);
              setTaskFocusedPanel(props.task.id, 'shell-toolbar:0');
              spawnShellForTask(props.task.id);
            }}
            tabIndex={-1}
            title={`Open terminal (${mod}+Shift+T)`}
            aria-label="Open terminal"
            style={toolbarBtnStyle(shellToolbarIdx() === 0 && shellToolbarFocused(), true)}
          >
            <TerminalSmallIcon size={14} style={{ 'flex-shrink': '0' }} />
          </button>
          <For each={projectBookmarks()}>
            {(bookmark, i) => (
              <button
                class="shell-toolbar-button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTask(props.task.id);
                  setTaskFocusedPanel(props.task.id, `shell-toolbar:${i() + 1}`);
                  runBookmark(bookmark.command);
                }}
                tabIndex={-1}
                title={bookmark.command}
                style={toolbarBtnStyle(shellToolbarIdx() === i() + 1 && shellToolbarFocused())}
              >
                <span>{extractLabel(bookmark.command)}</span>
              </button>
            )}
          </For>
          <AddCommandBookmark projectId={props.task.projectId} />
        </div>
        <TaskRunButtons task={props.task} />
        <Show when={shellCount() >= 2}>
          <ShellLayoutMenu taskId={props.task.id} mode={layout()} />
        </Show>
      </div>
      <Show when={hasShell()}>
        {/* Hidden, not unmounted, while collapsed (#204): disposing xterm on
            every toggle would lose scrollback and re-run mount effects; the
            fit addon already treats hidden terminals as unsized until the
            grid comes back. */}
        <div
          id={`${props.task.id}-shell-body`}
          class="shell-terminals-row"
          style={{
            flex: '1',
            'min-height': '0',
            display: shellCollapsed() ? 'none' : 'grid',
            'grid-template-columns': `repeat(${cols()}, minmax(0, 1fr))`,
            // Stacked shells keep a usable height; the area scrolls rather
            // than squeezing them when a pinned layout doesn't fit.
            'grid-auto-rows': cols() < shellCount() ? 'minmax(80px, 1fr)' : 'minmax(0, 1fr)',
            'overflow-x': 'hidden',
            'overflow-y': 'auto',
            background: theme.taskContainerBg,
          }}
        >
          <For each={props.task.shellAgentIds}>
            {(shellId, i) => {
              const initialCommand = consumePendingShellCommand(shellId);
              const launch = consumePendingShellLaunch(shellId);
              const setupScript = consumePendingSetupScript(shellId);
              const runScript = consumePendingRunScript(shellId);
              let readOutput: (() => string) | undefined;
              const badge = () => {
                const run = runShellInfo(shellId);
                return shellBadge({
                  setup: setupShellState(shellId),
                  run: run && { name: run.name, state: run.state },
                  exit: shellExits[shellId],
                });
              };
              let shellFocusFn: (() => void) | undefined;
              let registeredKey: string | undefined;

              createEffect(() => {
                const key = `${props.task.id}:${shellPanelId(i())}`;
                if (registeredKey && registeredKey !== key) unregisterFocusFn(registeredKey);
                if (shellFocusFn) registerFocusFn(key, shellFocusFn);
                registeredKey = key;
              });
              onCleanup(() => {
                if (registeredKey) unregisterFocusFn(registeredKey);
              });

              const isShellPanelFocused = () => isPanelFocused(props.task.id, shellPanelId(i()));

              return (
                <div
                  class="focusable-panel shell-terminal-container"
                  data-panel-focused={isShellPanelFocused() ? 'true' : 'false'}
                  style={{
                    'min-width': '0',
                    'min-height': '0',
                    overflow: 'hidden',
                    position: 'relative',
                    background: theme.taskPanelBg,
                    'border-left': i() % cols() > 0 ? '1px solid var(--border)' : undefined,
                    'border-top': i() >= cols() ? '1px solid var(--border)' : undefined,
                  }}
                  onPointerDown={() => setTaskFocusedPanel(props.task.id, shellPanelId(i()))}
                >
                  <button
                    class="shell-terminal-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeShell(props.task.id, shellId);
                    }}
                    title="Close terminal (Ctrl+Shift+Q)"
                    style={{
                      background: 'color-mix(in srgb, var(--island-bg) 85%, transparent)',
                      border: `1px solid ${theme.border}`,
                      color: theme.fgMuted,
                      cursor: 'pointer',
                      'border-radius': 'var(--radius-sm)',
                      padding: '2px 6px',
                      'line-height': '1',
                      'font-size': '15px',
                    }}
                  >
                    <CloseIcon size={12} />
                  </button>
                  {/* One corner for every status, so a change of status never shifts it. */}
                  <Show when={badge()}>
                    {(current) => (
                      <div
                        class="exit-badge"
                        style={{
                          position: 'absolute',
                          top: '8px',
                          right: '12px',
                          'z-index': '10',
                          'font-size': sf(12),
                          color: badgeColor(current()),
                          background: 'color-mix(in srgb, var(--island-bg) 80%, transparent)',
                          padding: '4px 12px',
                          'border-radius': 'var(--radius-md)',
                          border: `1px solid ${theme.border}`,
                        }}
                      >
                        {current().text}
                      </div>
                    )}
                  </Show>
                  <TerminalView
                    taskId={props.task.id}
                    agentId={shellId}
                    isShell
                    bookmarksEnabled={false}
                    isFocused={isShellPanelFocused()}
                    // Collapsed shells are display:none: drop their WebGL
                    // context like hidden tab panes in TaskAITerminal, so
                    // hidden terminals don't hold contexts against Chromium's
                    // cap. undefined reads as visible; explicit false disables.
                    visible={!shellCollapsed()}
                    command={launch?.command ?? ''}
                    args={launch?.args ?? ['-l']}
                    envFile={launch?.envFile}
                    cwd={props.task.worktreePath}
                    onEditAsDocument={
                      store.documentWorkspacesEnabled
                        ? (path) => editAsDocument(path, props.task.id)
                        : undefined
                    }
                    fileLinkMenu={(filePath, line) =>
                      fileLinkMenu(filePath, line, {
                        taskId: props.task.id,
                        worktreePath: props.task.worktreePath,
                        openDialog: markdownViewer.show,
                        openInSidePanel: props.onOpenInSidePanel,
                        changes: props.changes,
                        openImage: (path) =>
                          imageViewer.show(path, imageDestinationForTask(props.task.id)),
                      })
                    }
                    findBareFile={(name) => findBareFile(name, props.task)}
                    // As the task's agent runs: a sub-task's in its coordinator's container.
                    dockerMode={runsInDocker(props.task)}
                    dockerImage={dockerImageOf(props.task)}
                    dockerMountWorktreeParent={dockerMountsWorktreeParent(props.task)}
                    initialCommand={initialCommand}
                    shellScript={setupScript ?? runScript}
                    env={setupScript || runScript ? setupEnv() : undefined}
                    onData={(data) => markAgentOutput(shellId, data, props.task.id)}
                    onExit={(info) => {
                      noteSetupShellExit(shellId, props.task.name, info.exit_code, info.signal);
                      noteRunShellExit(shellId, props.task.name, info.exit_code, info.signal);
                      clearAgentActivity(shellId);
                      refreshTaskStatus(props.task.id);
                      setShellExits(shellId, {
                        exitCode: info.exit_code,
                        signal: info.signal,
                      });
                    }}
                    onReady={(focusFn) => {
                      shellFocusFn = focusFn;
                      if (registeredKey) registerFocusFn(registeredKey, focusFn);
                    }}
                    onBufferReady={(read) => (readOutput = read)}
                    paneActions={[
                      {
                        label: 'Send output to agent',
                        icon: () => <SendIcon size={14} />,
                        title:
                          "Add this terminal's output to the agent's prompt, to send with your note",
                        run: () => {
                          const output = readOutput?.();
                          if (output) stageTaskPrompt(props.task.id, terminalOutputPrompt(output));
                        },
                      },
                    ]}
                    fontSize={12}
                    // The setup terminal opens on its own and a run terminal is
                    // a log; neither may take focus from the prompt.
                    autoFocus={!setupScript && !runScript}
                  />
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      {markdownViewer.view()}
      {imageViewer.view()}
    </div>
  );
}
