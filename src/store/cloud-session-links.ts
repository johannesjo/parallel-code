/**
 * The claude.ai session a task's cloud handoff started. `claude --cloud` prints the
 * session link in the terminal the handoff opened; that link is the only record of
 * it, so it is read from the output and kept on the task.
 */

import { lastPrintedClaudeSessionId } from '../lib/claude-session-url';
import { setStore, store } from './core';

// A link can straddle two PTY chunks, so each scan reaches this far into the previous one.
const CHUNK_OVERLAP = 200;

/** Terminals running `claude --cloud`, by terminal id, with the task they belong to. */
const cloudTerminals = new Map<string, string>();

/** Marks a terminal as a task's cloud session, so the session link it prints is kept. */
export function watchCloudTerminal(terminalId: string, taskId: string): void {
  cloudTerminals.set(terminalId, taskId);
}

export function forgetCloudTerminal(terminalId: string): void {
  cloudTerminals.delete(terminalId);
}

/** Records the session link at the end of `tail`, the terminal's output up to and including `chunk`. */
export function noteCloudTerminalOutput(
  terminalId: string,
  output: { tail: string; chunk: string },
): void {
  const taskId = cloudTerminals.get(terminalId);
  if (!taskId) return;
  const recent = output.tail.slice(-(output.chunk.length + CHUNK_OVERLAP));
  const sessionId = lastPrintedClaudeSessionId(recent);
  if (!sessionId) return;
  const task = store.tasks[taskId];
  // Repaints print the same link again and again.
  if (!task || task.cloudSessionId === sessionId) return;
  setStore('tasks', taskId, 'cloudSessionId', sessionId);
}
