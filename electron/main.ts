import { registerBrowserHandlers } from './ipc/browser.js';
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  Menu,
  ipcMain,
  screen,
  session,
  shell,
} from 'electron';
import { buildMenuTemplate } from './menu-template.js';
import { restoreWindow } from './window-restore.js';
import { optInToHangStacks, watchWindowHealth } from './window-health.js';
import { initialWindowBounds, MIN_WINDOW_SIZE } from './window-bounds.js';
import { windowChromeOptions } from './window-chrome.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { registerAllHandlers } from './ipc/register.js';
import { registerLogHandler, warn as logWarn } from './log.js';
import { cancelAllConsults } from './ipc/ask-code.js';
import { gitOperationsRunning, stopGitOperations } from './ipc/git-operations.js';
import { recoverMerges, reopenMerges } from './ipc/merge-checkout.js';
import { reconcileWorktreeIntents } from './ipc/worktree-intents.js';
import { loadSandboxedWorktrees } from './ipc/sandboxed-worktrees.js';
import { getUserDataDir } from './user-data-dir.js';
import { taskResources } from './task-resources/controller.js';
import { installIpcTracing } from './ipc/trace.js';
import { acceptIpcOnlyFrom } from './ipc/sender-guard.js';
import { startAgentHookRuntime, stopAgentHookRuntime } from './agent-hooks/runtime.js';
import { openSavedState, reportRestoredState } from './saved-state.js';
import type { RestoredState } from './ipc/persistence.js';
import { killAllAgents } from './ipc/pty.js';
import { stopAllTaskScreens } from './ipc/task-screens.js';
import { removeAllCanvasConfigs } from './mcp/canvas-config.js';
import { stopAllPlanWatchers } from './ipc/plans.js';
import { stopAllDocumentWork } from './documents/register.js';
import { stopVoice } from './voice/register.js';
import { registerKeepAwakeHandlers, stopKeepAwake } from './keep-awake/register.js';
import { verificationRunner } from './ipc/verify.js';
import { scheduleCheckRunner } from './ipc/schedule-check.js';
import { IPC } from './ipc/channels.js';
import { gateIpcHandlersOn, resolveLoginShellEnv } from './login-env.js';
import {
  findProtocolUrl,
  handleProtocolUrl,
  registerParallelCodeProtocol,
} from './super-productivity/protocol.js';
import { guardFrameNavigation, registerVizFrameProtocol } from './viz-frame.js';
import { registerHtmlPageProtocol, registerHtmlPageScheme } from './html-page/register.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// One running copy per profile, and the lock is taken here rather than beside the
// window wiring because Electron's guidance is to take it as early as possible and
// this file gives that guidance teeth: resolveLoginShellEnv() below spawns an interactive login
// shell, which on a normal rc file (nvm, conda, compinit) costs on the order of half
// a second. A second launch is going to quit — spending that first would put the
// delay squarely on the icon-relaunch path the lock exists to make instant.
//
// Dev runs skip the lock deliberately, so `npm run dev` still starts while an
// installed build is running.
const singleInstanceLockHeld = app.isPackaged && app.requestSingleInstanceLock();
// Two questions, two names: whether this process holds the lock, and whether it
// should boot at all. A dev run answers no to the first and yes to the second,
// which is why one flag covering both would be wrong under either name.
const shouldStartApp = !app.isPackaged || singleInstanceLockHeld;

// Only the primary instance ever spawns a PTY, so it is the only one that needs
// the resolved login-shell environment. Resolved in the background so Electron
// startup, window creation and renderer load overlap the ~1 s shell; IPC
// handlers wait for it (see gateIpcHandlersOn in createWindow).
const loginEnvReady: Promise<void> = shouldStartApp ? resolveLoginShellEnv() : Promise.resolve();
if (!shouldStartApp) app.quit();

// Blink evicts the oldest WebGL context past 16 per renderer process, and every
// mounted terminal pane holds one — hidden task/tab terminals included. Past 16
// terminals the oldest panes silently lose their context and degrade to xterm's
// slower DOM renderer (janky scrolling). 64 covers heavy layouts (~20 tasks ×
// 3 panes — parallel tasks are the app's premise, so 32 was reachable) while
// staying bounded: Chromium keeps its cap low because past it GPU drivers tend
// to crash rather than report out-of-memory, so a huge value trades graceful
// eviction for GPU-process crashes on weak GPUs. The switch also raises the
// worker-context limit to the same value (unused — no WebGL in our workers).
app.commandLine.appendSwitch('max-active-webgl-contexts', '64');

// Verify that preload.cjs ALLOWED_CHANNELS stays in sync with the IPC enum.
// Logs a warning in dev if they drift — catches mismatches before they hit users.
//
// preload.cjs uses an inline ALLOWED_CHANNELS literal because sandboxed
// preloads cannot require arbitrary local JSON. Keep that literal in sync
// with the shared channel manifest that backs the IPC export.
function verifyPreloadAllowlist(): void {
  try {
    const preloadPath = path.join(__dirname, '..', 'electron', 'preload.cjs');
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const allowlistMatch = /new Set\(\[([\s\S]*?)\]\)/.exec(preloadSrc);
    if (!allowlistMatch) {
      console.warn('[preload-sync] preload.cjs ALLOWED_CHANNELS literal not found');
      return;
    }
    const preloadValues = new Set(
      [...allowlistMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]),
    );
    const enumValues = new Set(Object.values(IPC));
    const missing = [...enumValues].filter((v) => !preloadValues.has(v));
    const extra = [...preloadValues].filter((v) => !enumValues.has(v));
    if (missing.length > 0 || extra.length > 0) {
      console.warn(
        `[preload-sync] preload.cjs ALLOWED_CHANNELS drift: missing=${missing.join(', ')} extra=${extra.join(', ')}`,
      );
    }
  } catch {
    // Preload file may not be readable in packaged app — skip check
  }
}

if (!app.isPackaged) verifyPreloadAllowlist();

let mainWindow: BrowserWindow | null = null;

// Set only while an update relaunch is genuinely in flight — see the listener
// in `whenReady` — so `before-quit` can let that one quit through unchallenged.
let quittingForUpdate = false;

function getIconPath(): string | undefined {
  if (process.platform !== 'linux') return undefined;
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'icon.png');
  }
  return path.join(__dirname, '..', 'build', 'icon.png');
}

function setupApplicationMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        platform: process.platform,
        appName: app.name,
        onQuit: () => app.quit(),
      }),
    ),
  );
}

/** Report task worktrees an interrupted creation left behind. Runs before the
 *  window exists, so no task can be created before the journal is open. */
function reportOrphanedWorktrees(savedState: string | null): void {
  const journal = path.join(getUserDataDir(), 'worktree-intents.json');
  for (const orphan of reconcileWorktreeIntents(journal, savedState)) {
    logWarn('worktrees', 'orphaned worktree: task creation was interrupted before save', {
      ...orphan,
    });
  }
}

/** Puts back what a merge had set aside when the app stopped before it could. Runs before
 *  the window exists: the board is read from the journal until then, and every IPC handler
 *  waits behind this for the login shell's environment. Resolves to what became of each. */
function putBackInterruptedMerges(): Promise<string[]> {
  const merges = reopenMerges(path.join(getUserDataDir(), 'merge-journal.json'));
  return loginEnvReady.then(() => recoverMerges(merges));
}

/** Tells the user what is not as they left it, one dialog at a time. */
async function reportStart(
  win: BrowserWindow,
  restored: RestoredState | undefined,
  interrupted: Promise<string[]>,
): Promise<void> {
  if (restored) await reportRestoredState(win, restored);
  const outcomes = await interrupted;
  if (outcomes.length === 0 || win.isDestroyed()) return;
  await dialog.showMessageBox(win, {
    type: 'info',
    title: 'Parallel Code',
    message: 'An earlier merge was left unfinished',
    detail: outcomes.join('\n\n'),
    buttons: ['OK'],
  });
}

function createWindow(savedState: string | null) {
  const initial = initialWindowBounds(
    savedState,
    screen.getAllDisplays().map((d) => d.workArea),
  );
  mainWindow = new BrowserWindow({
    ...initial.bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    icon: getIconPath(),
    ...windowChromeOptions(process.platform),
    resizable: true,
    // Paints until the renderer loads, avoiding a white flash. Matches the
    // default Parallel Code background. shortcut: fixed colour, so light-theme users
    // see a dark frame first; read the saved preset here if that matters.
    backgroundColor: '#080c10',
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Terminal output is parsed on requestAnimationFrame, which a throttled
      // background window (hidden, minimized or occluded on macOS) stops
      // running. TUIs that query the terminal then time out waiting for the
      // reply. Cursor-position queries, which Codex exits over, are answered
      // in main (ipc/terminal-query-responder.ts); the rest still come from here.
      backgroundThrottling: false,
    },
  });

  // Order matters: register the LogFromRenderer handler BEFORE installing
  // the IPC tracing wrapper so log forwards don't themselves emit ipc/git
  // debug traces (which would triple log volume in dev/verbose).
  // Before any handler: previews render sites in renderers of their own.
  acceptIpcOnlyFrom(ipcMain, mainWindow.webContents);
  registerLogHandler(ipcMain);
  installIpcTracing(ipcMain);
  gateIpcHandlersOn(ipcMain, loginEnvReady);
  registerAllHandlers(mainWindow);
  registerKeepAwakeHandlers();
  registerBrowserHandlers(mainWindow);
  // The renderer picks up the maximized state on mount (syncWindowMaximized);
  // this resize event fires before it is listening.
  if (initial.maximized) mainWindow.maximize();

  // Open links in external browser instead of inside Electron
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell
        .openExternal(url)
        .catch((e: unknown) => console.warn('[main] Failed to open external URL:', e));
    }
    return { action: 'deny' };
  });

  const devOrigin = process.env.VITE_DEV_SERVER_URL;
  let allowedOrigin: string | undefined;
  try {
    if (devOrigin) allowedOrigin = new URL(devOrigin).origin;
  } catch {
    // Malformed dev URL — skip origin allowlist
  }

  // The app's own page, and nothing else on the disk: a document's markup is
  // rendered in this window, and a navigation away from index.html would hand
  // the preload's IPC surface to whatever it landed on.
  const appPage = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (allowedOrigin && url.startsWith(allowedOrigin)) return;
    if (url.split(/[?#]/)[0] === appPage) return;
    event.preventDefault();
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell
        .openExternal(url)
        .catch((e: unknown) => console.warn('[main] Failed to open external URL:', e));
    }
  });
  guardFrameNavigation(mainWindow.webContents);

  mainWindow.webContents.on('did-finish-load', () => {
    // Only now, because Electron moves this process to a control group of its own
    // while it starts, and tasks can't always be moved out of the first one.
    if (process.platform === 'linux') void taskResources.start();
    // Inject CSS to make data-tauri-drag-region work in Electron.
    mainWindow?.webContents.insertCSS(`
      [data-tauri-drag-region] { -webkit-app-region: drag; }
      [data-tauri-drag-region] button,
      [data-tauri-drag-region] input,
      [data-tauri-drag-region] select,
      [data-tauri-drag-region] textarea { -webkit-app-region: no-drag; }
    `);
  });

  // Without these a renderer crash or hang leaves no trace, so reports like
  // "the app crashed" can't tell a freeze from an OOM or a GPU failure. The
  // opt-in must be in place before the page loads.
  optInToHangStacks(session.defaultSession, mainWindow.webContents.id);
  watchWindowHealth(mainWindow);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Why the lock matters here: "Keep them alive in the background" hides the window
// instead of closing it, so a user who launches the app again is asking for the
// window they already have. Without the lock a second process starts, restores
// every persisted session from the same state file, and spawns a duplicate agent
// for each one — on top of the PTYs the hidden instance is still holding. The
// hidden window has no way back either, because nothing is listening for the
// launch. With the lock, a second launch becomes "show the window".
if (shouldStartApp) {
  // A second launch (icon, CLI, file manager) reaches the instance that owns
  // the lock as this event instead of starting a process of its own. On Linux
  // a `parallelcode://` link arrives the same way, as an argv entry.
  app.on('second-instance', (_event, argv) => {
    const url = findProtocolUrl(argv);
    if (url) handleProtocolUrl(url, mainWindow);
    else restoreWindow(mainWindow);
  });

  // macOS delivers links here, possibly before `ready` on a cold start — hence
  // registered at top level. The link is parked until the renderer asks.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleProtocolUrl(url, mainWindow);
  });

  registerHtmlPageScheme();
  app.whenReady().then(async () => {
    registerVizFrameProtocol();
    registerHtmlPageProtocol();

    // Grant microphone and clipboard access (deny camera/video)
    session.defaultSession.setPermissionRequestHandler(
      (_webContents, permission, callback, details) => {
        if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
          return callback(true);
        }
        if (permission === 'media') {
          const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
          return callback(types.every((t) => t === 'audio'));
        }
        callback(false);
      },
    );

    // electron-updater stages the install, then quits through `app.quit()`.
    // Vetoing that quit below would leave the update staged with the app still
    // running, so let it through — the window's own close prompt still asks about
    // running terminals, and `autoInstallOnAppQuit` re-applies the update on the
    // next quit if the user backs out. Both platform paths announce the relaunch
    // on Electron's own updater immediately before quitting (the AppImage updater
    // emits it by hand, Squirrel natively), so this is set only while a quit is
    // genuinely in flight — unlike a flag set when the install is *requested*,
    // which sticks for the whole session on the many paths where
    // `quitAndInstall()` returns without quitting.
    autoUpdater.on('before-quit-for-update', () => {
      quittingForUpdate = true;
    });

    // Listening before the window exists: a renderer cannot spawn a Claude
    // agent that misses its hooks. Failure falls back to PTY heuristics.
    await startAgentHookRuntime(() => mainWindow);
    setupApplicationMenu();
    // Before anything reads or saves it. Null: the user quits rather than start without it.
    const opened = await openSavedState();
    if (!opened) return app.quit();
    const savedState = opened.json;
    taskResources.onOutOfMemory = (taskGroup) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.TaskOutOfMemory, taskGroup);
    };
    // Before the window exists: the app runs git in task worktrees from then on.
    loadSandboxedWorktrees(path.join(getUserDataDir(), 'sandboxed-worktrees.json'), savedState);
    reportOrphanedWorktrees(savedState);
    const interrupted = putBackInterruptedMerges();
    createWindow(savedState);
    if (mainWindow) void reportStart(mainWindow, opened.restored, interrupted);
    registerParallelCodeProtocol();
    // Linux/Windows cold start: the link is a launch argument.
    const launchUrl = findProtocolUrl(process.argv);
    if (launchUrl) handleProtocolUrl(launchUrl, mainWindow);
  });
}

// A quit reaches `before-quit` *before* any window `close` event, so tearing
// down agents here destroyed the very terminals the close dialog was about to
// ask about — and destroyed them even when the user then cancelled the quit.
// Decide here, tear down in `will-quit`: route the quit through the window so
// the renderer's close handler owns the "kill / keep alive in background /
// cancel" decision, and nothing is destroyed until it answers.
//
// Consequence worth knowing: with terminals running this vetoes a macOS
// logout/restart too, the way any app with a confirm-on-quit prompt does.
app.on('before-quit', (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || quittingForUpdate) return;
  event.preventDefault();
  // The confirmation is a sheet on this window — a quit from the menu while the
  // app sits hidden or minimized must not prompt somewhere the user cannot see.
  restoreWindow(mainWindow);
  mainWindow.close();
});

let gitStopped = false;

// Runs only on a quit that got through the check above, so it cannot destroy
// anything the user still had a chance to cancel.
app.on('will-quit', (event) => {
  // First, with the instance lock still held: another copy would take a merge that is being
  // undone for one that crashed. Whatever takes longer, the next start puts back.
  if (gitOperationsRunning() && !gitStopped) {
    event.preventDefault();
    gitStopped = true;
    void stopGitOperations().finally(() => app.quit());
    return;
  }
  taskResources.dispose();
  // Hand the lock over before the blocking teardown below, not at process exit.
  // electron-updater's AppImage path spawns the replacement *before* quitting
  // (`doInstall` → `spawnLog(destination)`, then `setImmediate(() =>
  // app.quit())`), so the incoming process is already booting while this one is
  // still killing agents — and `killAllAgents()` blocks on a `docker kill` per
  // session. Holding the lock through that can make the replacement fail it and
  // quit: update applied, app never reappears. Releasing here also covers the
  // plain case, where someone relaunching during a slow shutdown would
  // otherwise be handed a window that is already going away.
  //
  // `will-quit` only runs on a quit that got past the veto above, so a
  // cancelled quit correctly keeps the lock. A no-op when none is held.
  app.releaseSingleInstanceLock();
  killAllAgents();
  // Killed agents may not report exit before the process ends; drop their credential files now.
  removeAllCanvasConfigs();
  // Detached process groups would outlive Electron otherwise.
  verificationRunner.cancelAll();
  scheduleCheckRunner.cancelAll();
  cancelAllConsults();
  stopAllTaskScreens();
  stopAgentHookRuntime();
  stopAllPlanWatchers();
  stopAllDocumentWork();
  stopVoice();
  stopKeepAwake();
});

// "Keep them alive in the background" hides the window; without this the dock
// icon is a dead end and the only way back is attempting to quit. `show()` alone
// left a minimized or buried window where it was — see restoreWindow.
app.on('activate', () => restoreWindow(mainWindow));

// Covers the GPU process, whose crash blanks every WebGL terminal at once.
app.on('child-process-gone', (_event, details) => {
  // Helpers exit cleanly at quit; only failures are worth a warning.
  if (details.reason === 'clean-exit') return;
  logWarn('app', 'child process gone', { ...details });
});

app.on('window-all-closed', () => {
  app.quit();
});
