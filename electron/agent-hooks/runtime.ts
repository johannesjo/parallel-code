import { type BrowserWindow } from 'electron';
import path from 'path';
import { IPC } from '../ipc/channels.js';
import { getUserDataDir } from '../user-data-dir.js';
import { getAgentPromptSnapshot, setAgentHookRuntime, userMayHaveStopped } from '../ipc/pty.js';
import { error as logError, info as logInfo } from '../log.js';
import { onClaudeUsageChanged, recordClaudeStatusLine } from '../ipc/claude-usage.js';
import { emitAgentHookEvent, emitAgentPrompt } from './events.js';
import { createCodexHookArgs } from './codex-trust.js';
import { createCodexTurnWatch, type CodexTurnWatch } from './codex-turn-watch.js';
import { startAgentHookServer, type AgentHookServer } from './server.js';
import {
  isCurrentAgentLaunch,
  observeAgentHook,
  onAgentActivityObservation,
} from './observations.js';
import type { AgentHookEventPayload } from './status.js';
import type { AgentBackgroundWork } from '../shared/background-work.js';

let server: AgentHookServer | null = null;
let stopObservations: (() => void) | undefined;
let stopUsage: (() => void) | undefined;
let codexTurns: CodexTurnWatch | undefined;

/** The screen of the launch an event came from; a restarted agent shows another turn's. */
function launchScreenText(event: AgentHookEventPayload): string | null {
  if (!isCurrentAgentLaunch(event.agentId, event.taskId, event.launchId ?? '')) return null;
  // As parsed so far: the settled screen is not there to read while a turn redraws.
  return getAgentPromptSnapshot(event.agentId, { parsedSoFar: true })?.text ?? null;
}

/**
 * Brings up the loopback hook receiver and hands its env/settings to the PTY
 * layer so every Claude Code and Codex launch from here on reports its own status.
 * Failure is logged and otherwise ignored: the PTY heuristics keep working.
 */
export async function startAgentHookRuntime(getWindow: () => BrowserWindow | null): Promise<void> {
  // Per-instance, not raw userData: this directory holds endpoint.env (loopback
  // port + bearer token), written only at startup, so sharing it between a dev
  // run and an installed build hands every agent's hook events to whichever
  // instance started last.
  const dir = path.join(getUserDataDir(), 'agent-hooks');
  stopObservations?.();
  stopObservations = onAgentActivityObservation((observation) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.AgentHookEvent, observation);
  });
  // Resolved per event: the server starts before the window exists so that no
  // Claude launch can race it, and the window may be recreated later.
  const forward = (event: AgentHookEventPayload): void => {
    observeAgentHook(event);
    // Main-process consumers (the MCP coordinator) get the event regardless of
    // window state — a coordinated sub-task keeps running with no window.
    emitAgentHookEvent(event);
  };
  // The usage store keeps the numbers; the renderer is only told they moved and re-reads them.
  // Subscribed before the server starts: chat sessions report usage without it.
  stopUsage?.();
  stopUsage = onClaudeUsageChanged(() => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.ClaudeUsageChanged);
  });
  const onUsage = (payload: unknown): void => {
    recordClaudeStatusLine(payload);
  };
  // shortcut: changes only, so a reloaded window shows no background work until the
  // next change — add a snapshot channel like AgentHookSnapshot if that matters.
  const onBackgroundWork = (work: AgentBackgroundWork): void => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.AgentBackgroundWork, work);
  };
  codexTurns?.stop();
  const turns = createCodexTurnWatch({ screenText: launchScreenText, onFailed: forward });
  codexTurns = turns;
  try {
    server = await startAgentHookServer({
      dir,
      onEvent: forward,
      onCodexEvent: turns.note,
      onPrompt: emitAgentPrompt,
      onUsage,
      onBackgroundWork,
      userStopped: userMayHaveStopped,
    });
  } catch (err) {
    logError('agent-hooks', 'failed to start hook server; using PTY heuristics only', err);
    return;
  }
  setAgentHookRuntime({
    claudeSettingsPath: server.claudeSettingsPath,
    buildPtyEnv: server.buildPtyEnv,
    codexHookArgs: createCodexHookArgs({ hookScriptPath: server.codexHookScriptPath }),
  });
  logInfo('agent-hooks', 'hook server listening', { port: server.port, dir });
}

export function stopAgentHookRuntime(): void {
  setAgentHookRuntime(null);
  stopObservations?.();
  stopObservations = undefined;
  stopUsage?.();
  stopUsage = undefined;
  codexTurns?.stop();
  codexTurns = undefined;
  const current = server;
  server = null;
  current?.close().catch((err: unknown) => {
    logError('agent-hooks', 'failed to close hook server', err);
  });
}
