import { createEffect, createRoot, createSignal, untrack } from 'solid-js';
import { isClaudeCommand } from '../lib/claude-cloud';
import { createStore, reconcile } from 'solid-js/store';
import { isAgentChat, isChatWorking } from './agent-chat';
import { isAgentSuspended } from './agent-suspend';
import { invoke } from '../lib/ipc';
import { isWindowVisible } from '../lib/windowVisibility';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import type { WorktreeStatus } from '../ipc/types';
import type { TaskGitStatusSnapshot } from './types';
import {
  detectBranchDivergence,
  divergenceKey,
  trackDivergence,
  type BranchDivergence,
  type DivergenceObservation,
} from '../lib/branch-divergence';
import { warn as logWarn, info as logInfo, errMessage } from '../lib/log';
import { adoptTaskBranch } from './task-branch';
import { forgetCloudTerminal, noteCloudTerminalOutput } from './cloud-session-links';
import { forgetPrintedPrLink, notePrintedPrLink } from './printed-pr-links';
import { getTaskKeptWarmAt, isKeepWarmPingInFlight, isKeepWarmTurnAt } from './keep-warm-flight';
import {
  clearAgentHookStatus,
  formatAgentHookTooltip,
  getAgentActivitySubject,
  getAgentHookStatus,
  noteAgentPromptSent,
  type AgentHookStatus,
} from './agentHookStatus';
import { getPrChecks, prBoardStatus, type PrBoardStatusKind } from './pr-checks-state';
import { isLandedTaskState } from './landing';
import { projectChatDecision } from './project-chat-decision';
import { taskLeadWatchId } from './task-prs';
import {
  AGENT_UPDATE_MENU_PATTERN,
  chunkContainsAgentPrompt,
  getAgentPromptReadiness,
  PROMPT_AFTER_MENU,
  PROMPT_PATTERNS,
  SELECTION_CURSOR_LINE,
  cursorRowsToLines,
  showsSelectionMenu,
  stripAnsi,
} from '../../electron/mcp/prompt-detect';

// --- Trust-specific patterns (subset of QUESTION_PATTERNS) ---
// These are auto-accepted when autoTrustFolders is enabled.
// Note: TUI apps (Ink/blessed) use ANSI cursor-positioning to lay out text.
// After stripping ANSI, words run together (e.g. "Itrustthisfolder"),
// so patterns must work without word boundaries or spaces.
const TRUST_PATTERNS: RegExp[] = [
  /\btrust\b.*\?/i, // normal text with spaces: "trust this folder?"
  /\ballow\b.*\?/i, // normal text: "allow access?"
  /trust.*folder/i, // TUI-garbled: "Itrustthisfolder"
  /confirm.*folder.*trust/i, // Copilot CLI: "Confirm folder trust" (normal and garbled)
];

// Safety guard: reject auto-trust if the dialog mentions dangerous operations.
// Uses \b so garbled TUI text ("forkeyboardshortcuts") doesn't false-positive.
// In garbled text, \b doesn't match between concatenated words — that's fine:
// Claude Code's trust dialog content is fixed and won't contain these keywords.
const TRUST_EXCLUSION_KEYWORDS =
  /\b(delet|remov|credential|secret|password|key|token|destro|format|drop)/i;

// Auto-trust presses Enter, which picks whatever option the cursor is on.
// Claude focuses "No, exit" when project settings grant permissions or run
// hooks, so Enter would quit the agent — leave those dialogs for the user.
// "noexit" covers TUI-garbled text where the space between words is lost.
const DECLINE_OPTION = /^(?:\d+\.\s*)?(?:no\b|noexit|don'?t|exit|quit|cancel|deny)/i;
const ACCEPT_OPTION = /^(?:\d+\.\s*)?(?:yes|(?:i\s*)?trust|allow|accept|proceed)/i;
const OPTION_CURSOR = /[❯›]|●(?=\s*\d+\.)/;

/** `wait` means no option is focused yet (partial frame), so Enter's target is unknown. */
type TrustDialogVerdict = 'accept' | 'wait' | 'decline';

function trustDialogVerdict(tail: string): TrustDialogVerdict {
  if (!looksLikeTrustDialog(tail)) return 'wait';
  const visible = stripAnsi(tail);
  if (TRUST_EXCLUSION_KEYWORDS.test(visible)) return 'decline';
  // Gemini CLI marks the selected radio option with ●. Copilot also prints ● as
  // an output bullet, so only a ● before a numbered option counts as a cursor.
  const focused = visible
    .split(OPTION_CURSOR)
    .slice(1)
    .map((line) => (line.split(/\r?\n/, 1)[0] ?? '').trim());
  // Check older frames too: a redraw focusing "Yes" can land in the same
  // analysis window as the frame that focused "No, exit".
  if (focused.some((text) => DECLINE_OPTION.test(text))) return 'decline';

  // Claude moves back up to overwrite a dialog. A line erase at the very
  // end may be the first half of that redraw, split across PTY writes.
  const frame = tail.slice(Math.max(0, findLastFrameStart(tail)));
  // eslint-disable-next-line no-control-regex
  const current = frame.split(/\x1b\[\d*A|\x1b\[[012]?K\s*$/).at(-1) ?? '';
  if (!looksLikeTrustDialog(current) || !OPTION_CURSOR.test(stripAnsi(current))) return 'wait';
  return ACCEPT_OPTION.test(focused.at(-1) ?? '') ? 'accept' : 'wait';
}

/** True when a detected trust dialog must not be accepted automatically. */
function blocksAutoTrust(tail: string): boolean {
  return trustDialogVerdict(tail) !== 'accept';
}

/** Agent-aware {@link blocksAutoTrust} that latches a declined dialog until it
 *  leaves the tail, so a redraw after the user moves the cursor to "Yes" is
 *  never accepted on their behalf. */
function blocksAutoTrustFor(state: AgentTrackingState, tail: string): boolean {
  if (state.autoTrustBlocked) return true;
  const verdict = trustDialogVerdict(tail);
  if (verdict === 'decline') state.autoTrustBlocked = true;
  return verdict !== 'accept';
}

// --- Consolidated per-agent tracking state ---
// Groups all per-agent Maps into one to prevent cleanup leaks.
interface AgentTrackingState {
  taskId?: string;
  autoTrustTimer?: ReturnType<typeof setTimeout>;
  autoTrustCooldown?: ReturnType<typeof setTimeout>;
  lastAutoTrustCheckAt?: number;
  autoTrustAcceptedAt?: number;
  /** Set once a trust dialog was blocked; cleared when no dialog is in the tail. */
  autoTrustBlocked?: boolean;
  lastDataAt?: number;
  /** Last meaningful output, excluding cursor/focus housekeeping. */
  lastContentAt?: number;
  lastIdleResetAt?: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  idleConfirmPending?: boolean;
  outputTailBuffer: string;
  /** Output since the last question check, to tell a redrawn question from one
   *  that only lingers in the tail because the TUI repaints changed rows only. */
  outputSinceQuestionCheck?: string;
  decoder: TextDecoder;
  lastAnalysisAt?: number;
  pendingAnalysis?: ReturnType<typeof setTimeout>;
  pendingAnalysisDueAt?: number;
  bracketedPasteEnabled?: boolean;
}

const agentStates = new Map<string, AgentTrackingState>();
// Tooltips must update even when output leaves the agent's activity unchanged.
const [lastOutputAt, setLastOutputAt] = createStore<Record<string, number | undefined>>({});
const [lastPromptAt, setLastPromptAt] = createStore<Record<string, number | undefined>>({});

function getAgentState(agentId: string): AgentTrackingState {
  let state = agentStates.get(agentId);
  if (!state) {
    state = { outputTailBuffer: '', decoder: new TextDecoder() };
    agentStates.set(agentId, state);
  }
  return state;
}

function updateBracketedPasteMode(state: AgentTrackingState, text: string): void {
  // Bracketed paste mode is controlled by CSI ? 2004 h/l.  Track the last
  // mode switch seen in the new PTY data so synthetic prompt sends can match
  // terminal paste semantics instead of arriving as rapid raw keystrokes.
  // eslint-disable-next-line no-control-regex
  const re = /\x1b\[\?2004([hl])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    state.bracketedPasteEnabled = m[1] === 'h';
  }
}

const POST_AUTO_TRUST_SETTLE_MS = 1_000;

function isAutoTrustPending(agentId: string): boolean {
  const state = agentStates.get(agentId);
  if (!state) return false;
  return state.autoTrustTimer !== undefined || state.autoTrustCooldown !== undefined;
}

/** True while auto-trust is handling or settling a dialog for this agent.
 *  Covers both the pending phase (timer scheduled, Enter not yet sent) and
 *  the settling phase (Enter sent, agent still initializing).
 *  Auto-send should wait until this returns false.
 *  Note: cleans up expired entries as a side effect to avoid a separate timer. */
export function isAutoTrustSettling(agentId: string): boolean {
  if (isAutoTrustPending(agentId)) return true;
  const state = agentStates.get(agentId);
  if (!state?.autoTrustAcceptedAt) return false;
  if (Date.now() - state.autoTrustAcceptedAt >= POST_AUTO_TRUST_SETTLE_MS) {
    state.autoTrustAcceptedAt = undefined;
    return false;
  }
  return true;
}

function clearAutoTrustState(agentId: string): void {
  const state = agentStates.get(agentId);
  if (!state) return;
  state.lastAutoTrustCheckAt = undefined;
  state.autoTrustAcceptedAt = undefined;
  state.autoTrustBlocked = undefined;
  if (state.autoTrustTimer !== undefined) {
    clearTimeout(state.autoTrustTimer);
    state.autoTrustTimer = undefined;
  }
  if (state.autoTrustCooldown !== undefined) {
    clearTimeout(state.autoTrustCooldown);
    state.autoTrustCooldown = undefined;
  }
}

export type TaskDotStatus = 'busy' | 'waiting' | 'ready' | 'review';
/** `active` means an agent is working. `shell_busy` means only a plain terminal
 *  is busy — informational, and never counted as needing attention. */
export type TaskAttentionState =
  | 'idle'
  | 'active'
  | 'shell_busy'
  | 'needs_input'
  | 'error'
  | 'ready'
  | 'review';

// --- Prompt detection helpers ---
// stripAnsi lives in the shared prompt-detect module (single source of truth);
// re-exported here for the store barrel and existing call sites.
export { stripAnsi };

const CODEX_STATUS_FOOTER_PATTERN = /^gpt-\S+[ \t]+[^\r\n]*[·•][ \t]+(?:\/|~\/)[^\r\n]*$/;
const CODEX_SHORTCUTS_FOOTER_PATTERN = /^\?\s*for\s*shortcuts(?:\s*\d+%\s*context\s*left)?$/;

/** Codex's empty composer contains a suggestion, with its help footer below it.
 * Cursor positioning can join these into one line after ANSI stripping. */
function looksLikeCodexComposer(output: string): boolean {
  return /›[^\r\n]*(?:\r?\n\s*)*\?\s*for\s*shortcuts(?:\s*\d+%\s*context\s*left)?\s*$/.test(output);
}

/** Returns true if `line` looks like a prompt waiting for input. */
function looksLikePrompt(line: string): boolean {
  const stripped = stripAnsi(line).trimEnd();
  if (stripped.length === 0) return false;
  return PROMPT_PATTERNS.some((re) => re.test(stripped));
}

function looksLikeBareAgentPrompt(line: string): boolean {
  return /^\s*[❯›]\s*$/.test(line.trimEnd());
}

function looksLikeBareShellPrompt(line: string): boolean {
  return /(?:^|\s)[$%#]\s*$/.test(line.trimEnd());
}

/** Prompts only a shell draws. They need not put a space before `$`/`#`, and
 *  PowerShell uses `>`. `❯`/`›` are excluded: agents run in a shell draw them too. */
function looksLikeShellOnlyPrompt(line: string): boolean {
  const trimmed = line.trim();
  return (
    looksLikeBareShellPrompt(trimmed) ||
    /^(?:\S+@\S+:[^\r\n]*|\[[^\r\n]+\])[$%#]$/.test(trimmed) ||
    /^PS [^\r\n]+>$/.test(trimmed)
  );
}

function looksLikeShellPrompt(line: string): boolean {
  return /[❯›]\s*$/.test(line.trim()) || looksLikeShellOnlyPrompt(line);
}

// --- Agent ready event callbacks ---
// Fired from markAgentOutput when a main prompt is detected in a PTY chunk.
const agentReadyCallbacks = new Map<string, () => void>();

/** Register a callback that fires once when the agent's main prompt is detected. */
export function onAgentReady(agentId: string, callback: () => void): void {
  agentReadyCallbacks.set(agentId, callback);
}

/** Remove a pending agent-ready callback. */
export function offAgentReady(agentId: string): void {
  agentReadyCallbacks.delete(agentId);
}

/** Fire the one-shot agentReady callback if the tail buffer shows a known agent prompt. */
function tryFireAgentReadyCallback(agentId: string): void {
  if (!agentReadyCallbacks.has(agentId)) return;
  const state = agentStates.get(agentId);
  const rawTail = state?.outputTailBuffer ?? '';
  const tailStripped = stripAnsi(rawTail)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (chunkContainsAgentPrompt(tailStripped)) {
    const cb = agentReadyCallbacks.get(agentId);
    agentReadyCallbacks.delete(agentId);
    if (cb) cb();
  }
}

/**
 * Normalize terminal output for quiescence comparison.
 * Strips ANSI, removes control characters, collapses whitespace so that
 * cursor repositioning and status bar redraws don't register as changes.
 */
export function normalizeForComparison(text: string): string {
  return (
    stripAnsi(text)
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Like normalizeForComparison, but only considers the most recently rendered
 * screen frame.  TUI agents (Copilot CLI, Codex CLI) redraw the full screen on
 * every frame using cursor-positioning escape codes without a screen-clear
 * between frames.  The raw tail buffer therefore grows with each redraw even
 * when the visible content is identical, making `normalizeForComparison(tail)`
 * produce a longer string on every call — which breaks the quiescence snapshot
 * comparison in PromptInput.
 *
 * This function finds the last occurrence of a "frame start" marker
 * (cursor-to-row-1 or screen-clear sequence) and normalizes only the content
 * from that point on.  Consecutive redraws of the same screen therefore
 * produce identical normalized strings, allowing the stability check to pass.
 *
 * Falls back to normalizeForComparison(text) when no frame-start marker is
 * found (regular line-oriented terminal output).
 */
export function normalizeCurrentFrame(rawTail: string): string {
  const frameStart = findLastFrameStart(rawTail);
  if (frameStart >= 0) {
    return normalizeForComparison(rawTail.slice(frameStart));
  }
  // No frame-start marker found (e.g. cursor-up redraws).  Each redraw appends
  // identical visible content so the full normalized string grows without bound.
  // Taking a fixed-size suffix stabilises the comparison: once two consecutive
  // frames have accumulated the last SUFFIX_LEN chars are always the same
  // repeating frame content.
  const SUFFIX_LEN = 1000;
  return normalizeForComparison(rawTail).slice(-SUFFIX_LEN);
}

function findLastFrameStart(rawTail: string): number {
  // Matches the beginning of a new render cycle:
  //   \x1b[H        — cursor home (row 1, col 1)
  //   \x1b[1;NNH    — cursor to row 1, any column
  //   \x1b[2J       — erase entire display
  //   \x1b[?1049h   — enter alternate screen buffer
  // eslint-disable-next-line no-control-regex
  const frameStartRe = /\x1b\[(?:H|1;\d+H|2J|\?1049h)/g;
  let frameStart = -1;
  let m: RegExpExecArray | null;
  while ((m = frameStartRe.exec(rawTail)) !== null) {
    frameStart = m.index;
  }
  return frameStart;
}

/** Patterns indicating the terminal is asking a question — do NOT auto-send.
 *  Includes both normal-text and TUI-garbled variants (no spaces between words
 *  after ANSI cursor-positioning sequences are stripped). */
const YES_NO_PROMPT = /\[y\/n\]\s*$/i;
const QUESTION_PATTERNS: RegExp[] = [
  YES_NO_PROMPT,
  /\(y(?:es)?\/n(?:o)?\)\s*$/i,
  /\btrust\b.*\?/i,
  /\bupdate\b.*\?/i,
  /\bproceed\b.*\?/i,
  /\boverwrite\b.*\?/i,
  /\bcontinue\b.*\?/i,
  /\ballow\b.*\?/i,
  /Do you want to/i,
  /Would you like to/i,
  /Are you sure/i,
  // TUI-garbled: words concatenated after ANSI strip ("Itrustthisfolder").
  /trust.*folder/i,
  // Claude Code 2.1.353 and later, in a Git worktree: "Trustthisrepository?".
  // Not in TRUST_PATTERNS: the user decides this one, also with auto-trust on.
  /trust\s*this\s*repository/i,
  // Copilot CLI header: "Confirm folder trust" (normal and TUI-garbled "Confirmfoldertrust").
  /confirm.*folder.*trust/i,
];

/** Find the byte offset just after the last screen-clearing ANSI sequence
 *  that has non-empty visible content after it.  Returns -1 when none is found.
 *
 *  Full-screen TUI apps (Ink, etc.) erase their display before every redraw.
 *  We walk backward through all clears and pick the last one that already has
 *  visible text after it.  This prevents a mid-redraw race where the most
 *  recent \x1b[2J was just emitted but the TUI hasn't written the new render
 *  yet — in that window the post-clear content is empty, causing a false
 *  negative that lets auto-send fire into an active dialog. */
function findLastNonEmptyScreenClear(raw: string): number {
  // \x1b[2J  – erase entire display (most common full-screen clear)
  // \x1b[?1049h – enter alternate screen buffer (fresh context on TUI start)
  // eslint-disable-next-line no-control-regex
  const re = /\x1b\[2J|\x1b\[\?1049h/g;
  const indices: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    indices.push(m.index + m[0].length);
  }
  // Walk from newest to oldest, return the first (newest) clear with content.
  for (let i = indices.length - 1; i >= 0; i--) {
    if (stripAnsi(raw.slice(indices[i])).trim().length > 0) {
      return indices[i];
    }
  }
  return -1;
}

/** A bare ❯/› line: the agent is back at its main prompt. Splits on a lone \r
 *  too, because Claude redraws its prompt after a \r on the status line. */
function hasBarePromptLine(visible: string): boolean {
  return visible.split(/\r\n?|\n/).some((l) => /^\s*[❯›]\s*$/.test(l));
}

/** True when recent output contains a question or confirmation prompt.
 *  Checks ALL recent lines because TUI dialogs render the question above
 *  selection options — the question text may not be the last line.
 *
 *  For full-screen TUI agents (e.g. Copilot CLI) that clear+redraw their
 *  display on every render cycle, only output *after* the most recent
 *  COMPLETE render is analysed.  This prevents stale question text from a
 *  previous render from keeping the question flag set indefinitely after the
 *  agent has returned to its prompt.  "Most recent complete render" means the
 *  last screen-clear that has non-empty visible content after it — skipping
 *  mid-redraw clears where the new render hasn't been written yet.
 *
 *  For agents that do not emit screen-clear sequences the full tail buffer
 *  is used, preserving the existing behaviour. */
export function looksLikeQuestion(tail: string): boolean {
  // Restrict analysis to content after the last COMPLETE screen clear.
  const clearIdx = findLastNonEmptyScreenClear(tail);
  const analysisTail = clearIdx >= 0 ? tail.slice(clearIdx) : tail;

  const visible = stripAnsi(analysisTail);
  // An explicit confirmation at the end of the output can follow an older idle composer.
  // Codex also inserts transcript text inside a scrolling region above its composer.
  // Resume checking for confirmations once that region has been reset.
  if (YES_NO_PROMPT.test(visible)) {
    // eslint-disable-next-line no-control-regex
    const afterRegionStart = analysisTail.split(/\x1b\[\d*;\d+r/).at(-1) ?? '';
    if (afterRegionStart === analysisTail) return true;
    const reset = afterRegionStart.lastIndexOf('\x1b[r');
    if (reset >= 0 && YES_NO_PROMPT.test(stripAnsi(afterRegionStart.slice(reset + 3)))) return true;
    // A long reply can push the composer outside the ordinary readiness probe.
    const beforeRegion = analysisTail.slice(0, analysisTail.length - afterRegionStart.length);
    if (hasBarePromptLine(stripAnsi(beforeRegion))) return false;
  }
  // Codex's update menu has no "?" (#336). Codex draws it with cursor moves,
  // so read it in rows; it is a question only until a prompt is drawn below it.
  const rows = stripAnsi(cursorRowsToLines(analysisTail));
  if (AGENT_UPDATE_MENU_PATTERN.test(rows) && showsSelectionMenu(rows)) return true;
  // Use the full visible content — do NOT slice to a small suffix.
  // TUI agents (Copilot CLI, Codex CLI) use cursor positioning instead of
  // newlines, so all rendered text collapses to one long string.  A 500-char
  // window only captures the selection options (❯ Yes / No) and misses the
  // question header ("Confirm folder trust", "Do you trust…?") that appears
  // earlier in the visual layout.  Visible content is always bounded by
  // TAIL_BUFFER_MAX raw bytes so scanning the full string is fast.
  const chunk = visible;
  const lines = chunk.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (lines.length === 0) {
    return false;
  }

  // --- Trust-dialog fast path ---
  // Check the current-frame raw bytes for trust phrases before any ANSI stripping.
  // Trust dialog text is written as atomic UTF-8 — ANSI codes appear between words,
  // not inside them, so a raw search reliably finds them.  Use analysisTail (not
  // full tail) to avoid matching stale trust-dialog content from old TUI frames
  // that have already been overwritten by a screen-clear.
  const rawLower = analysisTail.toLowerCase();
  if (rawLower.includes('confirm folder trust') || rawLower.includes('do you trust')) {
    // Bare ❯ on its own line means the dialog was already answered.
    if (!hasBarePromptLine(visible)) {
      return true;
    }
  }

  // Check trust patterns against the ANSI-stripped lines BEFORE the bare-❯ suppression.
  // TUI agents (Ink) render the trust dialog using cursor-positioning — after ANSI stripping
  // all content collapses to one long string.  If the PTY buffer was captured
  // mid-frame (e.g. right after the selection-cursor ❯ was written but before
  // the surrounding box-border was completed), that string can end with ❯,
  // which would normally trigger the bare-❯ suppression and return false.
  // Trust dialogs are high-confidence: if the visible content contains a trust
  // pattern, we return true immediately — UNLESS a bare-❯-only line is present
  // (which would mean the question was already answered and the agent is back
  // at its main prompt with old trust-dialog text still in the buffer).
  const hasTrustContent = lines.some((line) => {
    const trimmed = line.trimEnd();
    return TRUST_PATTERNS.some((re) => re.test(trimmed));
  });
  if (hasTrustContent) {
    // A bare ❯ on its own line means the agent returned to its prompt after
    // the trust dialog was already handled (old text lingers in the tail buffer).
    if (!hasBarePromptLine(visible)) {
      return true;
    }
  }

  // If a known agent main prompt (❯ or ›) is visible on its own line or at
  // the end of a line, any earlier question/trust dialog text has already been
  // answered — not a live question.
  // TUI selection UIs also use ❯, but always followed by option text
  // (e.g. "❯ Yes"), so they won't produce a bare ❯ line or end-of-line ❯.
  //
  // We scan the last 8 lines (not just the last 3) because some TUI agents
  // (e.g. Codex CLI) render a multi-line footer/help bar *below* the prompt,
  // pushing the bare ❯/› line several positions up from the end.
  //
  // A dialog Claude redraws in place over its input box leaves the replaced box
  // ahead of the dialog in the tail (#259); a live selection menu after the
  // newest question marks that case, so only a prompt after it counts. Other
  // renderers can emit a reply after a prompt they leave in place, so without
  // a menu the whole tail still decides.
  const questionLine = lines.findLast(isQuestionLine);
  if (questionLine === undefined) return false;
  // Cursor-drawn screens collapse into one line once stripped, so a pattern
  // could join two rows: Codex's "Update available!" and its footer's
  // "? for shortcuts" read as one question. A real question fits on a row, or
  // wraps onto the next one.
  if (!rows.split('\n').some(isQuestionLine) && !wrapsOntoNextRow(analysisTail)) return false;
  const afterQuestion = visible.slice(visible.lastIndexOf(questionLine));
  const scope = SELECTION_CURSOR_LINE.test(afterQuestion) ? afterQuestion : visible;
  if (scope === afterQuestion && PROMPT_AFTER_MENU.test(afterQuestion)) return false;
  const scopeLines = scope.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const lastLine = lines[lines.length - 1].trimEnd();
  const recentLines = scopeLines.slice(-8);
  // Suppress when the agent is sitting at its real main input prompt — any
  // earlier question/dialog text still lingering in the buffer has already been
  // answered.  chunkContainsAgentPrompt is the same readiness detector the
  // coordinator trusts to inject prompts; unlike the bare-❯ checks below it
  // splits on a lone \r and scans the last ~1000 chars, so it recognises the
  // bare ❯/›/--INSERT-- line even when a deep status footer or a \r-separated
  // TUI redraw pushes it out of this function's \r?\n line-split window.  It
  // returns not-ready for trust/permission/selection dialogs and busy states,
  // so real questions are preserved.  Normalisation mirrors
  // coordinator.ts:normalizedTail (control chars → space, preserving \r and \n).
  const readyProbe = scope
    // eslint-disable-next-line no-control-regex -- preserve \r and \n as line breaks for anchored prompt detection.
    .replace(/[\x00-\x09\x0b-\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (
    chunkContainsAgentPrompt(readyProbe) ||
    recentLines.some(looksLikeBareAgentPrompt) ||
    /[❯›]\s*$/.test(lastLine) ||
    looksLikeBareShellPrompt(lastLine)
  ) {
    return false;
  }

  return true;
}

/** True when a question starts on one screen row and ends on the row below it.
 *  Rows come from cursor positioning, so only rows drawn as neighbours on screen
 *  join; a partial repaint skips unchanged rows between the ones it draws. */
function wrapsOntoNextRow(tail: string): boolean {
  // eslint-disable-next-line no-control-regex -- CUP/HVP: ESC [ row ; col H|f
  const parts = tail.split(/\x1b\[(\d*)(?:;\d*)?[Hf]/);
  // split() puts each captured row number before the text drawn there; Codex
  // draws a row word by word, so pieces drawn in a row on the same row merge.
  const drawn: { row: number; text: string }[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const row = Number(parts[i] || 1);
    const text = stripAnsi(parts[i + 1] ?? '');
    const last = drawn.at(-1);
    if (last?.row === row) last.text += ` ${text}`;
    else drawn.push({ row, text });
  }
  return drawn.some((run, i) => {
    const next = drawn[i + 1];
    if (next?.row !== run.row + 1) return false;
    const end = run.text.split(/\r?\n/).at(-1) ?? '';
    return isQuestionLine(`${end} ${next.text.split(/\r?\n/)[0] ?? ''}`);
  });
}

function isQuestionLine(line: string): boolean {
  const trimmed = line.trimEnd();
  return trimmed.length > 0 && QUESTION_PATTERNS.some((re) => re.test(trimmed));
}

function isAutoHandledTrustQuestion(tail: string): boolean {
  if (blocksAutoTrust(tail)) return false;
  const visible = stripAnsi(tail); // full visible — see looksLikeQuestion for rationale
  const lines = visible.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return !lines.some((line) => {
    const trimmed = line.trimEnd();
    if (trimmed.length === 0) return false;
    // Lines matching trust patterns are handled by auto-trust — skip them.
    if (TRUST_PATTERNS.some((re) => re.test(trimmed))) return false;
    // If a line matches a non-trust question pattern, this is NOT only a trust question.
    return QUESTION_PATTERNS.some((re) => re.test(trimmed));
  });
}

/** True when the tail buffer's question patterns are entirely from trust/allow
 *  dialogs that global auto-trust will handle. Returns false when:
 *  - autoTrustFolders is disabled
 *  - the tail doesn't contain trust dialog patterns
 *  - exclusion keywords (delete, password, etc.) are present
 *  - non-trust question patterns are also found in the tail */
export function isTrustQuestionAutoHandled(tail: string): boolean {
  return store.autoTrustFolders && isAutoHandledTrustQuestion(tail);
}

/** Agent-aware variant for coordinator sub-tasks where trust handling can be
 *  forced by the task launch policy even when global auto-trust is disabled. */
export function isAgentTrustQuestionAutoHandled(agentId: string, tail: string): boolean {
  return (
    (store.autoTrustFolders || isAutoTrustForced(agentId)) &&
    !agentStates.get(agentId)?.autoTrustBlocked &&
    isAutoHandledTrustQuestion(tail)
  );
}

/** True when recent output contains a trust or permission dialog. */
function looksLikeTrustDialog(tail: string): boolean {
  // Raw-text fast path: trust dialog phrases are literal UTF-8 in the PTY stream.
  // ANSI codes appear between/around words but not splitting individual words, so a
  // case-insensitive raw search reliably finds them without stripping first.
  const rawLower = tail.toLowerCase();
  if (rawLower.includes('confirm folder trust') || rawLower.includes('do you trust')) {
    return true;
  }

  const visible = stripAnsi(tail); // full visible — see looksLikeQuestion for rationale
  const lines = visible.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.some((line) => TRUST_PATTERNS.some((re) => re.test(line.trimEnd())));
}

// --- Agent question tracking ---
// When the output containing each terminal question was last observed. Keep
// this reactive even when the question stays present: new output can establish
// a hookless question after a hook superseded its previous terminal evidence.
const [questionAgents, setQuestionAgents] = createSignal<ReadonlyMap<string, number>>(new Map());

/** True when the agent's terminal is showing a question or confirmation dialog. */
export function isAgentAskingQuestion(agentId: string): boolean {
  const agent = store.agents[agentId];
  if (agent && isAgentChat(store.tasks[agent.taskId], agentId))
    return !!agent.chatState?.requests.length;
  return questionAgents().has(agentId);
}

/** True when the agent's terminal has requested bracketed paste mode. */
export function isAgentBracketedPasteEnabled(agentId: string): boolean {
  return agentStates.get(agentId)?.bracketedPasteEnabled === true;
}

// When each agent's current question first appeared (epoch ms). Cleared as soon
// as the question goes away, so an entry only ever describes the open question.
const questionSinceByAgent = new Map<string, number>();

function updateQuestionState(agentId: string, hasQuestion: boolean): void {
  const asking = untrack(questionAgents);
  const state = agentStates.get(agentId);
  const unseen = state?.outputSinceQuestionCheck ?? '';
  if (state) state.outputSinceQuestionCheck = '';
  // Codex repaints only changed rows, so an answered dialog stays in the tail
  // under later output. Only output that draws the question again re-confirms
  // it; otherwise a newer hook or program status ("done") would never win.
  const lingers = asking.has(agentId) && !terminalAsks(agentId, unseen, state?.taskId);
  const observedAt = (lingers ? asking.get(agentId) : state?.lastContentAt) ?? 0;
  if (hasQuestion ? asking.get(agentId) === observedAt : !asking.has(agentId)) return;

  const next = new Map(asking);
  if (hasQuestion) {
    next.set(agentId, observedAt);
    if (!asking.has(agentId)) questionSinceByAgent.set(agentId, Date.now());
  } else {
    next.delete(agentId);
    questionSinceByAgent.delete(agentId);
  }
  setQuestionAgents(next);
}

export interface TaskOpenQuestion {
  /** The agent whose terminal is showing the question. */
  agentId: string;
  /** When the question appeared (epoch ms). */
  since: number;
}

/** This task's newest open question — who is asking and since when — or null
 *  when nothing in the task is asking.
 *
 *  Deliberately independent of `getTaskAttentionState`: that function reports a
 *  single prioritized status, so an exited-non-zero agent (`error`) or a review
 *  flag hides a question another agent is still blocked on. The sidebar tray
 *  and mobile status sync read this instead. The desktop-notification watcher
 *  still classifies `needs_input` from the attention state and inherits that
 *  masking. */
export function getTaskOpenQuestion(taskId: string): TaskOpenQuestion | null {
  return getTaskOpenQuestions(taskId)[0] ?? null;
}

/** Every unanswered agent, independently of errors, review flags, and other askers. */
export function getTaskOpenQuestions(taskId: string): TaskOpenQuestion[] {
  const asking = questionAgents(); // reactive read
  const task = store.tasks[taskId];
  if (!task) return [];

  const questions: TaskOpenQuestion[] = [];
  const runningAgentIds = task.agentIds.filter(
    (id) => store.agents[id]?.status === 'running' || isAgentChat(task, id),
  );
  for (const agentId of new Set([...runningAgentIds, ...task.shellAgentIds])) {
    const since = agentQuestionSince(agentId, asking);
    if (since === undefined) continue;
    questions.push({ agentId, since });
  }
  return questions.sort((a, b) => b.since - a.since);
}

function agentQuestionSince(
  agentId: string,
  asking: ReadonlyMap<string, number>,
): number | undefined {
  const agent = store.agents[agentId];
  if (agent && isAgentChat(store.tasks[agent.taskId], agentId))
    return agent.chatState?.requests.at(-1)?.since;
  const hook = getAgentHookStatus(agentId);
  if (hook?.state === 'waiting') return hook.since;
  if ((hook && isHookWorking(agentId, hook)) || !asking.has(agentId)) return undefined;
  // A newer hook supersedes old terminal evidence, including when the terminal
  // unmounted or its throttled analysis ran after the hook arrived.
  if (hook && (asking.get(agentId) ?? 0) < hook.updatedAt) return undefined;
  // The observation and onset maps are separate structures kept in step by
  // `updateQuestionState`, their sole writer. This is the one place they meet,
  // so it is the one place that has to tolerate them drifting apart.
  return questionSinceByAgent.get(agentId);
}

// --- Agent activity tracking ---
// Agent IDs considered "active" (updated on coarser schedule). Keyed per agent so
// one agent starting or going idle re-runs only its own task's status reads; a
// shared Set re-ran every task's status per agent, which hung starts with many tasks.
const [activeAgents, setActiveAgents] = createStore<Record<string, true | undefined>>({});
// Sampled from the live PTYs, independently of output and pane visibility.
const [busyShells, setBusyShells] = createStore<Record<string, boolean | undefined>>({});

// How long after the last data event before transitioning back to idle.
// AI agents routinely go silent for 10-30s during normal work (thinking,
// API calls, tool use), so this needs to be long enough to cover those pauses.
const IDLE_TIMEOUT_MS = 15_000;
// A visible agent prompt that is not the last line (Claude's input box, Gemini's
// composer) can stay on screen mid-turn. Working agents keep repainting spinners
// and elapsed timers (at least once per second), so a prompt followed by this
// much silence is idle. Mirrors herdr's pending-idle confirmation.
const PROMPT_IDLE_CONFIRM_MS = 2_000;
// Gemini and Copilot keep their composer visible beside this hint while working
// (herdr's working marker for both). Checked per chunk, not in the shared busy
// patterns, so a hint left in the tail cannot stall auto-send after the turn.
const WORKING_CANCEL_HINT_PATTERN = /\besc\s+(?:again\s+)?(?:to\s+)?cancel\b/i;
// Throttle reactive updates while already active.
const THROTTLE_MS = 1_000;

// Tail buffer per agent — keeps the last N bytes of PTY output for prompt matching.
// Must be large enough to hold a full TUI dialog render (with ANSI codes) so that
// question text at the top of the dialog isn't truncated away.  16 KB is
// comfortable for multi-frame Ink TUI renders (~1.5 KB/frame) plus any startup
// banner that Copilot CLI emits before entering the alternate screen.
const TAIL_BUFFER_MAX = 16_384;

// Throttle for background (non-active) auto-trust checks so we don't run
// ANSI strip + regex on every PTY chunk from every agent.
const AUTO_TRUST_BG_THROTTLE_MS = 500;

// Per-agent timestamp of last expensive analysis (question/prompt detection).
const ACTIVE_ANALYSIS_INTERVAL_MS = 200;
const BACKGROUND_ANALYSIS_INTERVAL_MS = 1_200;

function addToActive(agentId: string): void {
  setActiveAgents(agentId, true);
}

function removeFromActive(agentId: string): void {
  setActiveAgents(agentId, undefined);
}

function resetIdleTimer(agentId: string, timeoutMs = IDLE_TIMEOUT_MS): void {
  const state = getAgentState(agentId);
  state.lastIdleResetAt = Date.now();
  state.idleConfirmPending = timeoutMs < IDLE_TIMEOUT_MS;
  setLastPromptAt(agentId, state.idleConfirmPending ? state.lastIdleResetAt : undefined);
  if (state.idleTimer !== undefined) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    removeFromActive(agentId);
    state.idleTimer = undefined;
    state.idleConfirmPending = false;
  }, timeoutMs);
}

function cancelPendingAnalysis(state: AgentTrackingState): void {
  if (state.pendingAnalysis !== undefined) {
    clearTimeout(state.pendingAnalysis);
    state.pendingAnalysis = undefined;
  }
  state.pendingAnalysisDueAt = undefined;
}

function runAgentAnalysis(agentId: string, now: number): void {
  const state = getAgentState(agentId);
  cancelPendingAnalysis(state);
  state.lastAnalysisAt = now;
  analyzeAgentOutput(agentId);
}

function scheduleAgentAnalysis(agentId: string, intervalMs: number, now: number): void {
  const state = getAgentState(agentId);
  const lastAnalysis = state.lastAnalysisAt ?? 0;
  if (now - lastAnalysis >= intervalMs) {
    runAgentAnalysis(agentId, now);
    return;
  }

  const delay = intervalMs - (now - lastAnalysis);
  const dueAt = now + delay;
  if (
    state.pendingAnalysis !== undefined &&
    state.pendingAnalysisDueAt !== undefined &&
    state.pendingAnalysisDueAt <= dueAt
  ) {
    return;
  }

  cancelPendingAnalysis(state);
  state.pendingAnalysisDueAt = dueAt;
  state.pendingAnalysis = setTimeout(() => {
    runAgentAnalysis(agentId, Date.now());
  }, delay);
}

/** Mark an agent as active when it is first spawned.
 *  Ensures agents start as "busy" before any PTY data arrives. */
export function markAgentSpawned(agentId: string): void {
  const state = getAgentState(agentId);
  state.outputTailBuffer = '';
  state.bracketedPasteEnabled = false;
  clearAutoTrustState(agentId);
  state.lastAnalysisAt = undefined;
  cancelPendingAnalysis(state);
  state.lastDataAt = Date.now();
  setLastOutputAt(agentId, undefined);
  // This also runs on reattachment. Main launch lifecycle observations alone
  // invalidate hook evidence for an actual replacement process.
  addToActive(agentId);
  resetIdleTimer(agentId);
}

/** True when the task owning this agent should always auto-handle trust dialogs,
 *  regardless of the autoTrustFolders setting. Coordinator sub-tasks with
 *  skipPermissions run autonomously — trust dialogs must never block them. */
function isAutoTrustForced(agentId: string): boolean {
  const taskId = agentStates.get(agentId)?.taskId;
  if (!taskId) return false;
  const task = store.tasks[taskId];
  return !!(task?.coordinatedBy && task?.skipPermissions);
}

/** Try to auto-accept trust/permission dialogs for any agent (active or background).
 *  Lightweight check that only runs trust-specific patterns. */
function tryAutoTrust(agentId: string, rawTail: string): boolean {
  if (!store.autoTrustFolders && !isAutoTrustForced(agentId)) {
    return false;
  }
  if (isAutoTrustPending(agentId)) {
    return false;
  }
  const state = getAgentState(agentId);
  if (blocksAutoTrustFor(state, rawTail)) {
    return false;
  }

  // Short delay to let the TUI finish rendering before sending Enter.
  state.autoTrustTimer = setTimeout(() => {
    state.autoTrustTimer = undefined;
    // The dialog may have been redrawn during the delay (e.g. focus moved to
    // "No, exit"); Enter must only confirm what is focused now.
    const tail = state.outputTailBuffer;
    if (
      (!store.autoTrustFolders && !isAutoTrustForced(agentId)) ||
      blocksAutoTrustFor(state, tail)
    ) {
      updateQuestionState(agentId, terminalAsks(agentId, tail, state.taskId));
      return;
    }
    // Clear stale trust-dialog content (including ❯ selection cursor) so
    // chunkContainsAgentPrompt only fires on the agent's real prompt.
    state.outputTailBuffer = '';
    // Deregister the agent-ready callback so the fast path (immediate ❯
    // detection) is disabled.  The agent may render ❯ before it's fully
    // initialized — the quiescence fallback (1500ms of stable output)
    // is more reliable after trust acceptance.
    agentReadyCallbacks.delete(agentId);
    // Start the settling period — blocks auto-send for POST_AUTO_TRUST_SETTLE_MS
    // to give slow-starting agents (e.g. Claude Code) time to fully initialize.
    state.autoTrustAcceptedAt = Date.now();
    invoke(IPC.WriteToAgent, { agentId, data: '\r' }).catch((err) => {
      logWarn('tasks.autoTrust', 'WriteToAgent failed during auto-trust accept', { err });
    });
    // If questionJustActivated raced ahead and set human_control before
    // auto-trust suppressed the question state, release it back to coordinator.
    const taskId = state.taskId;
    const task = taskId ? store.tasks[taskId] : undefined;
    if (
      taskId &&
      task?.coordinatedBy &&
      task.controlledBy === 'human' &&
      !task.promptDraftActive &&
      !task.terminalInputPending
    ) {
      setStore('tasks', taskId, 'userActivityHoldUntil', undefined);
      setStore('tasks', taskId, 'controlledBy', 'coordinator');
      invoke(IPC.MCP_ControlChanged, { taskId, controlledBy: 'coordinator' }).catch(() => {});
    }
    // Cooldown: ignore trust patterns for 1s so the same dialog
    // isn't re-matched while the PTY output transitions.
    // (The tail buffer is cleared above, so re-detection is only possible
    // if the agent immediately re-shows a trust dialog.)
    state.autoTrustCooldown = setTimeout(() => {
      state.autoTrustCooldown = undefined;
    }, 1_000);
  }, 50);
  return true;
}

/** Standalone terminals pass their own id as the task id. */
function isShellTerminal(agentId: string, taskId: string | undefined): boolean {
  return !!(
    taskId &&
    (store.tasks[taskId]?.shellAgentIds.includes(agentId) ||
      store.terminals[taskId]?.agentId === agentId)
  );
}

/** A shell's live question waits on the cursor line (`Proceed? [y/N] `). Once a
 *  command has finished, that line is the prompt, so a question further up is old
 *  output — and an idle shell prints nothing that would clear it. Agents keep the
 *  whole-tail check: their dialogs draw options below the question. */
function terminalAsks(agentId: string, tail: string, taskId: string | undefined): boolean {
  if (!isShellTerminal(agentId, taskId)) return looksLikeQuestion(tail);
  const lastLine = stripAnsi(tail)
    .split(/\r\n?|\n/)
    .findLast((line) => line.trim() !== '');
  if (lastLine === undefined) return false;
  // A prompt can carry question-like words: a branch `update-deps` and git's `?`.
  const atPrompt = looksLikeShellPrompt(lastLine);
  return !atPrompt && isQuestionLine(lastLine);
}

/** Run expensive prompt/question/agent-ready detection on the tail buffer.
 *  Called at most every ANALYSIS_INTERVAL_MS (200ms) per agent. */
function analyzeAgentOutput(agentId: string): void {
  const state = getAgentState(agentId);
  const rawTail = state.outputTailBuffer;
  let hasQuestion = terminalAsks(agentId, rawTail, state.taskId);
  if (state.autoTrustBlocked && !looksLikeTrustDialog(rawTail)) state.autoTrustBlocked = undefined;

  // Suppress question state for trust dialogs when auto-trust is enabled —
  // whether we just scheduled auto-trust or it's already pending/in cooldown.
  // Without this, subsequent analysis calls re-detect the stale dialog text in
  // the tail buffer and set hasQuestion=true, which disables the prompt
  // textarea and steals focus to the terminal.
  // Also force this for coordinator sub-tasks with skipPermissions — they run
  // autonomously and trust dialogs must never block them regardless of the setting.
  if (hasQuestion && (store.autoTrustFolders || isAutoTrustForced(agentId))) {
    if (!blocksAutoTrustFor(state, rawTail)) {
      // Auto-trust may not have fired yet if this is the first analysis for
      // an active task that just became visible — trigger it now.
      tryAutoTrust(agentId, rawTail);
      hasQuestion = false;
    }
  }

  updateQuestionState(agentId, hasQuestion);

  // Agent-ready prompt scanning. Uses the tail buffer (always current) so
  // throttled/trailing calls don't miss prompts from intermediate chunks.
  // Guard: don't fire if the tail buffer contains a question — TUI selection
  // UIs (e.g. "trust this folder?") also use ❯ as a cursor.
  // Also skip while auto-trust Enter is scheduled (50ms window) — the ❯ in
  // the selection UI is a false positive.  After the timer fires, the tail
  // buffer is cleared so only the agent's real prompt can trigger this.
  if (!hasQuestion && state.autoTrustTimer === undefined) tryFireAgentReadyCallback(agentId);
}

/** Call this from the TerminalView Data handler with the raw PTY bytes.
 *  Detects prompt patterns to immediately mark agents idle instead of
 *  waiting for the full idle timeout. */
export function markAgentOutput(agentId: string, data: Uint8Array, taskId?: string): void {
  const now = Date.now();
  const state = getAgentState(agentId);
  if (taskId && !state.taskId) state.taskId = taskId;
  state.lastDataAt = now;

  const text = state.decoder.decode(data, { stream: true });
  const hasContent = !!normalizeForComparison(text);
  if (hasContent) state.lastContentAt = now;
  updateBracketedPasteMode(state, state.outputTailBuffer.slice(-16) + text);
  const combined = state.outputTailBuffer + text;
  state.outputTailBuffer =
    combined.length > TAIL_BUFFER_MAX
      ? combined.slice(combined.length - TAIL_BUFFER_MAX)
      : combined;
  state.outputSinceQuestionCheck = ((state.outputSinceQuestionCheck ?? '') + text).slice(
    -TAIL_BUFFER_MAX,
  );
  if (state.taskId) {
    notePrintedPrLink(agentId, state.taskId, { tail: state.outputTailBuffer, chunk: text });
  }
  noteCloudTerminalOutput(agentId, { tail: state.outputTailBuffer, chunk: text });

  // Expensive analysis (regex, ANSI strip) now runs for all task agents, with a
  // slower cadence for background tasks so off-screen attention still updates.
  const isActiveTask = !taskId || taskId === store.activeTaskId;

  // Auto-trust runs for ALL agents (including background tasks) so trust
  // dialogs are accepted immediately without needing to switch to the task.
  // Active-task agents also get full analysis; background agents keep a faster
  // trust-only path plus a slower full analysis path for attention updates.
  if (
    (store.autoTrustFolders || isAutoTrustForced(agentId)) &&
    !isAutoTrustPending(agentId) &&
    !isActiveTask
  ) {
    const lastCheck = state.lastAutoTrustCheckAt ?? 0;
    if (now - lastCheck >= AUTO_TRUST_BG_THROTTLE_MS) {
      state.lastAutoTrustCheckAt = now;
      tryAutoTrust(agentId, state.outputTailBuffer);
    }
  }

  scheduleAgentAnalysis(
    agentId,
    isActiveTask ? ACTIVE_ANALYSIS_INTERVAL_MS : BACKGROUND_ANALYSIS_INTERVAL_MS,
    now,
  );

  // Focus, cursor and mode updates are terminal housekeeping, not agent work.
  // Keep tracking their raw bytes above, but do not change or extend activity.
  if (!hasContent) return;
  // The tooltip shows seconds; writing per chunk re-runs it many times a second.
  if (now - (lastOutputAt[agentId] ?? 0) >= 1_000) setLastOutputAt(agentId, now);

  const latestOutput = stripAnsi(text.slice(Math.max(0, findLastFrameStart(text))));
  const frame = stripAnsi(combined.slice(Math.max(0, findLastFrameStart(combined))));
  const shell = isShellTerminal(agentId, state.taskId);
  const shortcutsFooter = CODEX_SHORTCUTS_FOOTER_PATTERN.test(latestOutput.trim());
  // The composer and footer may arrive in separate PTY chunks. In that case
  // keep startup/working indicators from the same frame in the readiness check.
  const composerOutput = shortcutsFooter ? frame : latestOutput;
  const codexComposer = looksLikeCodexComposer(composerOutput);
  const readiness = getAgentPromptReadiness(composerOutput);
  const canBeIdle = readiness.ready || readiness.reason === 'no_prompt';
  // A separately delivered footer says nothing about the turn. Preserve both
  // activity and its timer instead of reinterpreting a prompt from older output.
  if (
    CODEX_STATUS_FOOTER_PATTERN.test(latestOutput.trim()) ||
    (shortcutsFooter && (!codexComposer || !canBeIdle))
  )
    return;

  // A payload can contain multiple redraws; only the latest frame is current.
  // Strip controls before splitting so a cursor-only line cannot hide a prompt.
  const lines = frame
    .slice(-1000)
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // Codex renders its model/worktree footer below the input. Only skip this
  // known footer, never arbitrary output that followed an earlier prompt.
  if (CODEX_STATUS_FOOTER_PATTERN.test(lines.at(-1) ?? '')) lines.pop();
  const lastLine = lines.at(-1) ?? '';
  // A finished command can print agent status phrases ("Working (1s)"). They
  // must not outweigh a prompt that only a shell draws.
  const shellPrompt = shell && looksLikeShellOnlyPrompt(lastLine);
  if ((canBeIdle && (looksLikePrompt(lastLine) || codexComposer)) || shellPrompt) {
    // Prompt detected — agent is idle. Remove from active set immediately.
    //
    // NOTE: do NOT cancel pendingAnalysis here.  TUI agents (Copilot CLI,
    // Codex) use Ink which positions the ❯ selection cursor in a separate
    // PTY chunk BEFORE the surrounding dialog text.  If we cancelled the
    // trailing analyzeAgentOutput call at that point, the trust dialog would
    // never be detected by looksLikeQuestion, tryAutoTrust would never run,
    // isAutoTrustSettling would stay false, and the initial prompt would get
    // sent into the active trust dialog.  Allow the trailing analysis to run
    // so question/trust state is always up-to-date.

    // Preserve real question state even when the prompt arrives inside the
    // analysis throttle window (common for background Y/n confirmations).
    // Without this fast-path check, cancelling the pending analysis would drop
    // the question signal and the task would incorrectly look idle.
    const hasQuestion = terminalAsks(agentId, state.outputTailBuffer, state.taskId);
    updateQuestionState(agentId, hasQuestion);

    // Fire the agentReady callback (used by PromptInput auto-send).
    // The chunkContainsAgentPrompt guard inside tryFireAgentReadyCallback
    // ensures shell prompts ($, %) don't trigger it.
    tryFireAgentReadyCallback(agentId);

    if (state.idleTimer !== undefined) {
      clearTimeout(state.idleTimer);
      state.idleTimer = undefined;
    }
    // Only an agent composer can supersede its working hook. Tools can print
    // shell prompts and quoted confirmations as ordinary output.
    setLastPromptAt(agentId, looksLikeBareAgentPrompt(lastLine) || codexComposer ? now : undefined);
    removeFromActive(agentId);
    return;
  }

  // Plain shells aren't agent composers — a Vim "-- INSERT --" status line or
  // a Starship "❯" prompt can match AGENT_READY_TAIL_PATTERNS without the
  // shell being between turns, so they keep the normal 15s idle timeout.
  if (readiness.ready && !shell && !WORKING_CANCEL_HINT_PATTERN.test(composerOutput)) {
    addToActive(agentId);
    resetIdleTimer(agentId, PROMPT_IDLE_CONFIRM_MS);
    return;
  }

  // Non-prompt output — agent is producing real work.
  if (activeAgents[agentId]) {
    const lastReset = state.lastIdleResetAt ?? 0;
    // A pending prompt confirmation must not survive real work.
    if (now - lastReset < THROTTLE_MS && !state.idleConfirmPending) return;
    resetIdleTimer(agentId);
    return;
  }

  addToActive(agentId);
  resetIdleTimer(agentId);
}

/** When the agent's terminal last printed something other than housekeeping;
 *  unknown until its terminal is mounted and prints. Reactive. */
export function getAgentLastOutputAt(agentId: string): number | undefined {
  return lastOutputAt[agentId];
}

/** Return the last ~4096 chars of raw PTY output for `agentId`. */
export function getAgentOutputTail(agentId: string): string {
  return agentStates.get(agentId)?.outputTailBuffer ?? '';
}

/** True when the agent is not mid-turn (e.g. sitting at a prompt). Hook state
 *  wins over output heuristics, as in the task status. */
export function isAgentIdle(agentId: string): boolean {
  const agent = store.agents[agentId];
  // Background work holds the agent busy, as the hook gate does for a terminal. The
  // chat composer reads the chat status itself, so the user can still send meanwhile.
  if (agent && isAgentChat(store.tasks[agent.taskId], agentId))
    return agent.chatState?.status === 'ready' && !agent.chatState.backgroundTasks;
  return !busyShells[agentId] && !isAgentWorking(agentId);
}

/** Lightweight busy marker for input the app just submitted — adds to active
 *  set + resets idle timer, and shows a hooked agent's new turn at once.
 *  Unlike markAgentSpawned this preserves the output tail buffer. */
export function markAgentBusy(agentId: string): void {
  addToActive(agentId);
  resetIdleTimer(agentId);
  noteAgentPromptSent(agentId);
}

/** Its terminal unmounted while the session runs on, so output stops arriving here.
 *  Past output must not make that silence read as Claude idling at its prompt (see
 *  `isHookWorking`); the first output after a remount dates it again. */
export function forgetAgentOutput(agentId: string): void {
  setLastPromptAt(agentId, undefined);
  setLastOutputAt(agentId, undefined);
}

/** Clean up timers when an agent exits. */
export function clearAgentActivity(agentId: string): void {
  setBusyShells(agentId, undefined);
  forgetAgentOutput(agentId);
  forgetPrintedPrLink(agentId);
  forgetCloudTerminal(agentId);
  const state = agentStates.get(agentId);
  if (state) {
    clearAutoTrustState(agentId);
    if (state.idleTimer !== undefined) clearTimeout(state.idleTimer);
    cancelPendingAnalysis(state);
  }
  agentStates.delete(agentId);
  agentReadyCallbacks.delete(agentId);
  removeFromActive(agentId);
  updateQuestionState(agentId, false);
  clearAgentHookStatus(agentId);
}

// --- Derived status ---

function isTaskReady(taskId: string): boolean {
  const git = store.taskGitStatus[taskId];
  const prChecks = getPrChecks(taskLeadWatchId(taskId));
  return Boolean(
    isGitStatusUsable(git) &&
    git.has_committed_changes &&
    !git.has_uncommitted_changes &&
    prChecks?.overall !== 'failure' &&
    !prChecks?.failing,
  );
}

/** Only the task's own open PR can be compared with its worktree in Finish. */
export function worktreeDiffersFromPr(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (
    task?.gitIsolation !== 'worktree' ||
    task.closingStatus ||
    isLandedTaskState(task.landingState)
  )
    return false;
  const pr = getPrChecks(taskId);
  const git = store.taskGitStatus[taskId];
  return Boolean(
    pr?.headSha &&
    pr.headRefName === task.branchName &&
    !pr.merged &&
    git?.current_branch === task.branchName &&
    git.head_sha &&
    git.head_sha !== pr.headSha &&
    isTaskGitStatusFresh(taskId),
  );
}

/** The PR status shown on task cards, accounting for the task's local commits. */
export function taskPrBoardStatus(
  taskId: string,
  watchId: string,
): { kind: PrBoardStatusKind; label: string; headMismatch?: boolean } | null {
  const status = prBoardStatus(getPrChecks(watchId));
  if (status?.kind === 'ready' && watchId === taskId && worktreeDiffersFromPr(taskId))
    return { kind: 'blocked', label: 'Local branch differs from PR', headMismatch: true };
  return status;
}

/** `ready` only knows nothing failed, so name what the PR checks actually say:
 *  pending CI is not ready to merge, green CI only once GitHub would take the
 *  merge, and without a PR there is nothing to vouch for. */
export function getReadyLabel(taskId: string): string {
  const status = taskPrBoardStatus(taskId, taskLeadWatchId(taskId));
  if (status?.kind === 'ready' || status?.kind === 'running') return status.label;
  return 'Ready';
}

/** An agent exited with an error, or a running one reported that its turn
 *  failed (API error, rate limit) and stopped working with its process still up. */
function hasTaskAgentError(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;
  // Closing kills the agents on purpose; their signal exit is not a failure.
  if (task.closingStatus === 'closing' || task.closingStatus === 'removing') return false;
  return task.agentIds.some((id) => {
    const agent = store.agents[id];
    // Waiting to be resumed is not a failure, though it shares `exited` with one.
    if (isAgentSuspended(agent)) return false;
    if (agent && isAgentChat(task, id)) return !!agent.chatState?.error;
    if (agent?.status === 'running') {
      const hook = getAgentHookStatus(id);
      // A failed keep-warm ping is the keep-warm's to handle, not the user's.
      return hook?.event === 'StopFailure' && !isKeepWarmTurnAt(id, hook.since);
    }
    if (agent?.status !== 'exited') return false;
    return agent.exitCode !== 0 || agent.signal !== null;
  });
}

/** Hook state wins when present: a self-reported turn in flight is not a question,
 *  however much the screen looks like one. Only once the turn has ended do the
 *  heuristics get a say — login and trust prompts arrive with no hook at all. */
export function isAgentBlockedOnInput(agentId: string): boolean {
  return agentQuestionSince(agentId, questionAgents()) !== undefined;
}

/** Hooks run for Claude only when its command is `claude` (main's `isClaudeCommand`). */
export function isClaudeAgent(agentId: string): boolean {
  return isClaudeCommand(store.agents?.[agentId]?.def?.command ?? '');
}

/** Claude can lose its Stop hook. A quiet prompt or dialog observed after its
 *  latest foreground work report can then establish that it is waiting. */
function isHookWorking(agentId: string, hook: AgentHookStatus): boolean {
  if (hook.state !== 'working') return false;
  if (hook.background || activeAgents[agentId] || !isClaudeAgent(agentId)) return true;
  if (lastOutputAt[agentId] === undefined) return true;
  const inputAt = Math.max(lastPromptAt[agentId] ?? 0, questionAgents().get(agentId) ?? 0);
  return inputAt <= hook.updatedAt;
}

/** For readers of a hook's `working` state: whether that claim still stands (see `isHookWorking`). */
export function isAgentHookWorking(agentId: string): boolean {
  const hook = getAgentHookStatus(agentId);
  return !!hook && isHookWorking(agentId, hook);
}

/** Same precedence for activity: output still streaming after `Stop` is the
 *  agent redrawing its prompt, not work, and must not hold the task busy. */
function isAgentWorking(agentId: string): boolean {
  const agent = store.agents[agentId];
  if (agent && isAgentChat(store.tasks[agent.taskId], agentId))
    return isChatWorking(agent.chatState);
  const hook = getAgentHookStatus(agentId);
  return hook ? isHookWorking(agentId, hook) : !!activeAgents[agentId];
}

/** A keep-warm ping's turn is no work of the user's: task status, the Board,
 *  notifications and briefs all read the task as still idle. Its agent alone
 *  shows the turn, so nothing else is typed into it meanwhile. */
function isAgentVisiblyWorking(agentId: string): boolean {
  return isAgentWorking(agentId) && !isKeepWarmPingInFlight(agentId);
}

/** Between turns with nothing asked of the user, by the same hook-first
 *  precedence as the task status rather than the raw output heuristics. */
export function isAgentSettled(agentId: string): boolean {
  return !isAgentWorking(agentId) && !isAgentBlockedOnInput(agentId);
}

function hasRunningAgentActivity(taskId: string, predicate: (id: string) => boolean): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;

  return task.agentIds.some((id) => {
    const agent = store.agents[id];
    return (agent?.status === 'running' || isAgentChat(task, id)) && predicate(id);
  });
}

/** After-turn work waits for every live agent, including one paused at a question. */
export function areTaskAgentsSettled(taskId: string): boolean {
  // eslint-disable-next-line solid/reactivity -- the predicate runs synchronously in the caller's reactive scope
  return !hasRunningAgentActivity(taskId, (id) => !isAgentSettled(id));
}

function hasShellActivity(taskId: string, predicate: (id: string) => boolean): boolean {
  return store.tasks[taskId]?.shellAgentIds.some((id) => predicate(id)) ?? false;
}

function hasRunningTaskActivity(taskId: string, predicate: (id: string) => boolean): boolean {
  return hasRunningAgentActivity(taskId, predicate) || hasShellActivity(taskId, predicate);
}

/** True when the task waits on input only because a plain terminal asks, e.g. a
 *  shell's startup `[Y/n]`. Without saying so, "Waiting for input" reads as the
 *  agent's question and stays put however often the agent is answered. */
export function isTaskTerminalAsking(taskId: string): boolean {
  return (
    hasShellActivity(taskId, isAgentBlockedOnInput) &&
    !hasRunningAgentActivity(taskId, isAgentBlockedOnInput)
  );
}

/** Working agents can coexist with a question or review in another pane. */
export function isTaskWorking(taskId: string): boolean {
  return hasRunningAgentActivity(taskId, isAgentVisiblyWorking);
}

export function getTaskAttentionState(taskId: string): TaskAttentionState {
  const task = store.tasks[taskId];
  if (!task) return 'idle';

  if (hasTaskAgentError(taskId)) return 'error';

  if (task.needsReview) return 'review';

  const hasQuestion = hasRunningTaskActivity(taskId, isAgentBlockedOnInput);
  // Project chat flagged a decision it asked in its reply text.
  if (hasQuestion || projectChatDecision(taskId)) return 'needs_input';

  if (isTaskWorking(taskId)) return 'active';

  if (isTaskReady(taskId)) return 'ready';

  // A plain terminal producing output is not agent work, so it reports itself
  // separately and ranks below `ready` — otherwise a dev server or watcher
  // masks a task that is actually finished for as long as it keeps printing.
  return hasBusyShell(taskId) ? 'shell_busy' : 'idle';
}

function hasBusyShell(taskId: string): boolean {
  return (
    store.tasks[taskId]?.shellAgentIds.some((id) => activeAgents[id] || busyShells[id]) ?? false
  );
}

/** A plain terminal is busy. Ready and review outrank it in the
 *  attention state, yet a finished task can still have a dev server running,
 *  so this reports it under them too. Questions, errors and working agents
 *  outside review keep the say. */
export function isTaskTerminalBusy(taskId: string): boolean {
  const attention = getTaskAttentionState(taskId);
  if (attention === 'shell_busy') return true;
  return (attention === 'ready' || attention === 'review') && hasBusyShell(taskId);
}

/** Attention is an aggregate; name the pane supplying its activity evidence. */
export function getTaskActivityTooltip(taskId: string): string {
  const keptWarmAt = getTaskKeptWarmAt(taskId);
  const evidence = taskActivityEvidence(taskId);
  if (keptWarmAt === undefined) return evidence;
  const at = new Date(keptWarmAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${evidence}\nPrompt cache kept warm ${at}`;
}

function taskActivityEvidence(taskId: string): string {
  const task = store.tasks[taskId];
  if (!task) return 'Activity evidence unavailable';
  const ids = task.agentIds;
  const agentId =
    ids.find(isAgentBlockedOnInput) ??
    ids.find((id) => isAgentWorking(id)) ??
    ids.find((id) => getAgentHookStatus(id)) ??
    ids[0];
  if (!agentId) return 'Activity evidence unavailable';
  // A chat sends no hook reports and has no terminal output; its own state is the evidence.
  if (isAgentChat(task, agentId)) {
    const activity = isAgentBlockedOnInput(agentId)
      ? 'Waiting for input'
      : isAgentWorking(agentId)
        ? 'Working'
        : 'Idle';
    return `${getAgentActivitySubject(agentId)} · ${activity} · Activity from the chat`;
  }
  const hook = getAgentHookStatus(agentId);
  // A terminal question after a finished hook turn belongs to terminal evidence,
  // and so does a working claim the terminal shows has gone quiet.
  const terminalDecides =
    hook?.state === 'done'
      ? isAgentBlockedOnInput(agentId)
      : hook?.state === 'working' && !isHookWorking(agentId, hook);
  if (hook && !terminalDecides) {
    return formatAgentHookTooltip({ ...hook, agentId });
  }
  const outputAt = lastOutputAt[agentId];
  if (outputAt !== undefined) {
    const activity = isAgentBlockedOnInput(agentId)
      ? 'Waiting for input'
      : isAgentWorking(agentId)
        ? 'Recent terminal activity'
        : 'No ongoing activity detected';
    return `${getAgentActivitySubject(agentId)} · ${activity} · Activity inferred from terminal output · observed ${new Date(outputAt).toLocaleString()}`;
  }
  return `${getAgentActivitySubject(agentId)} · Activity unknown · process state (${store.agents[agentId]?.status ?? 'unknown'}) · observation time unknown`;
}

export function taskNeedsAttention(taskId: string): boolean {
  const attention = getTaskAttentionState(taskId);
  return (
    attention === 'active' ||
    attention === 'needs_input' ||
    attention === 'error' ||
    attention === 'review'
  );
}

export function getTaskDotStatus(taskId: string): TaskDotStatus {
  const task = store.tasks[taskId];
  if (!task) return 'waiting';

  // Shell panes are deliberately excluded: `busy` reads as "the agent is doing
  // something", which a terminal running a dev server is not.
  if (hasRunningAgentActivity(taskId, isAgentVisiblyWorking)) return 'busy';

  if (task.needsReview) return 'review';

  if (task.gitIsolation === 'none') return 'waiting';
  if (isTaskReady(taskId)) return 'ready';
  return 'waiting';
}

// --- Git status polling ---

const GIT_STATUS_STALE_MS = 5 * 60_000;
const gitRefreshVersions = new Map<string, number>();
const gitStatusStaleTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Whether the task's git status is fresh enough to tell `ready` from `idle`. */
export function isTaskGitStatusKnown(taskId: string): boolean {
  return isGitStatusUsable(store.taskGitStatus[taskId]);
}

/** Whether the last git status read still describes the worktree, even while a
 *  re-read runs: refreshes start on every agent spawn and exit, and a verdict that
 *  drops out for each would make the board jump. A placeholder (never read) fails. */
export function isTaskGitStatusFresh(taskId: string): boolean {
  const git = store.taskGitStatus[taskId];
  return Boolean(
    git && !git.error && !git.stale && Date.now() - git.refreshedAt <= GIT_STATUS_STALE_MS,
  );
}

function isGitStatusUsable(git: TaskGitStatusSnapshot | undefined): git is TaskGitStatusSnapshot {
  return Boolean(
    git &&
    !git.error &&
    !git.refreshing &&
    !git.stale &&
    Date.now() - git.refreshedAt <= GIT_STATUS_STALE_MS,
  );
}

function nextGitRefreshVersion(taskId: string): number {
  const version = (gitRefreshVersions.get(taskId) ?? 0) + 1;
  gitRefreshVersions.set(taskId, version);
  return version;
}

function isCurrentGitRefresh(taskId: string, version: number): boolean {
  return gitRefreshVersions.get(taskId) === version;
}

function clearGitStatusStaleTimer(taskId: string): void {
  const timer = gitStatusStaleTimers.get(taskId);
  if (timer !== undefined) {
    clearTimeout(timer);
    gitStatusStaleTimers.delete(taskId);
  }
}

function scheduleGitStatusStaleTimer(taskId: string, refreshedAt: number): void {
  clearGitStatusStaleTimer(taskId);
  const delay = Math.max(0, refreshedAt + GIT_STATUS_STALE_MS - Date.now() + 1);
  const timer = setTimeout(() => {
    gitStatusStaleTimers.delete(taskId);
    const current = store.taskGitStatus[taskId];
    if (!store.tasks[taskId] || current?.refreshedAt !== refreshedAt) return;
    if (current.error || current.refreshing || current.stale) return;
    setStore('taskGitStatus', taskId, { ...current, stale: true });
  }, delay);
  gitStatusStaleTimers.set(taskId, timer);
}

// Per-task divergence sightings for the two-snapshot debounce. Not reactive on
// purpose: entries only change together with a store.taskGitStatus write, so
// getBranchDivergence stays reactive through the snapshot it reads.
const divergenceObservations = new Map<string, DivergenceObservation | null>();

/**
 * Confirmed divergence between the branch a task tracks and the branch the
 * agent actually put its worktree on. Null until the same divergence has
 * survived two consecutive git-status snapshots (agents switch branches
 * transiently mid-rebase).
 */
export function getBranchDivergence(taskId: string): BranchDivergence | null {
  const task = store.tasks[taskId];
  const snapshot = store.taskGitStatus[taskId];
  if (!task || !snapshot) return null;
  const divergence = detectBranchDivergence(task, snapshot);
  if (!divergence) return null;
  const obs = divergenceObservations.get(taskId);
  return obs && obs.key === divergenceKey(divergence) && snapshot.refreshedAt > obs.firstSeenAt
    ? divergence
    : null;
}

export function clearTaskGitStatusTracking(taskId: string): void {
  clearGitStatusStaleTimer(taskId);
  gitRefreshVersions.delete(taskId);
  divergenceObservations.delete(taskId);
}

/** Auto-adopt a confirmed divergent branch as the task branch. Runs after
 *  every successful snapshot write; the two-snapshot debounce inside
 *  getBranchDivergence keeps transient checkouts (rebases, bisects) from
 *  adopting. The banner on the task explains what happened and offers undo;
 *  an undone (dismissed) branch is never re-adopted. */
function maybeAdoptDivergentBranch(taskId: string): void {
  const divergence = getBranchDivergence(taskId);
  if (divergence?.kind !== 'switched' || !divergence.adoptable) return;
  const task = store.tasks[taskId];
  // Don't touch branch identity mid-close: cleanup deletes by branch name.
  if (!task || task.closingStatus) return;
  logInfo('taskStatus', 'Auto-adopting branch the agent switched the worktree to', {
    taskId,
    from: task.branchName,
    to: divergence.branch,
  });
  adoptTaskBranch(taskId, divergence.branch);
}

async function refreshTaskGitStatus(
  taskId: string,
  options: { invalidateExisting?: boolean } = {},
): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || task.gitIsolation === 'none') return;
  const version = nextGitRefreshVersion(taskId);

  if (options.invalidateExisting) {
    clearGitStatusStaleTimer(taskId);
    const previous = store.taskGitStatus[taskId];
    setStore(
      'taskGitStatus',
      taskId,
      previous
        ? { ...previous, refreshing: true, stale: false }
        : {
            has_committed_changes: false,
            has_uncommitted_changes: false,
            current_branch: null,
            base_branch: null,
            refreshedAt: 0,
            refreshing: true,
          },
    );
  }

  try {
    const status = await invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
      worktreePath: task.worktreePath,
      baseBranch: task.baseBranch,
    });
    if (!store.tasks[taskId] || !isCurrentGitRefresh(taskId, version)) return;
    const refreshedAt = Date.now();
    const next: TaskGitStatusSnapshot = {
      // Optional keys the merge below would otherwise keep from an older snapshot.
      // An unreadable worktree or a failed line count leaves them out.
      has_commits_ahead: undefined,
      head_sha: undefined,
      lines_added: undefined,
      lines_removed: undefined,
      remote: undefined,
      remote_divergence: undefined,
      ...status,
      refreshedAt,
      // Solid's setStore MERGES objects at a path instead of replacing them,
      // so flags from earlier snapshots survive any write that omits them. A
      // single failed refresh (error), 5-minute polling gap (stale), or
      // invalidateExisting pass (refreshing) would otherwise poison the
      // snapshot for the rest of the session, permanently suppressing branch
      // divergence detection and the ready status. `error: undefined` deletes
      // the key on merge.
      refreshing: false,
      stale: false,
      error: undefined,
    };
    // Update the divergence debounce before the snapshot write so consumers
    // reacting to the write read a consistent observation.
    divergenceObservations.set(
      taskId,
      trackDivergence(
        divergenceObservations.get(taskId) ?? null,
        detectBranchDivergence(task, next),
        refreshedAt,
      ),
    );
    setStore('taskGitStatus', taskId, next);
    scheduleGitStatusStaleTimer(taskId, refreshedAt);
    maybeAdoptDivergentBranch(taskId);
  } catch (err) {
    if (!store.tasks[taskId] || !isCurrentGitRefresh(taskId, version)) return;
    clearGitStatusStaleTimer(taskId);
    const previous = store.taskGitStatus[taskId];
    setStore(
      'taskGitStatus',
      taskId,
      previous
        ? {
            ...previous,
            refreshing: false,
            error: errMessage(err),
          }
        : {
            has_committed_changes: false,
            has_uncommitted_changes: false,
            current_branch: null,
            base_branch: null,
            refreshedAt: 0,
            refreshing: false,
            error: errMessage(err),
          },
    );
  }
}

let isRefreshingAll = false;
let refreshAllStartedAt = 0;

/** Refresh git status for inactive tasks (active task is handled by its own 5s timer,
 *  except while the window is hidden and that timer pauses).
 *  Limits concurrency to avoid spawning too many parallel git processes. */
export async function refreshAllTaskGitStatus(): Promise<void> {
  if (isRefreshingAll && Date.now() - refreshAllStartedAt < 60_000) return;
  isRefreshingAll = true;
  refreshAllStartedAt = Date.now();
  try {
    const taskIds = store.taskOrder;
    const currentTaskId = store.activeTaskId;
    const windowVisible = isWindowVisible();
    const toRefresh = taskIds.filter((taskId) => {
      // Active task is covered by the faster refreshActiveTaskGitStatus timer
      // — while it runs. Hidden, the sweep keeps it from going stale.
      if (taskId === currentTaskId && windowVisible) return false;
      if (!store.tasks[taskId]) return false;
      // Only agent work makes a snapshot moot. A busy shell (dev server) or a
      // prompt redraw must not freeze it until it goes stale and drops `ready`.
      return !isTaskWorking(taskId);
    });

    // Process in batches of 4 to limit concurrent git processes
    const BATCH_SIZE = 4;
    for (let i = 0; i < toRefresh.length; i += BATCH_SIZE) {
      const batch = toRefresh.slice(i, i + BATCH_SIZE);
      await Promise.allSettled(batch.map((taskId) => refreshTaskGitStatus(taskId)));
    }
  } finally {
    isRefreshingAll = false;
  }
}

/** Refresh git status for the currently active task only. A 5s cadence is for
 *  a watched UI; while the window is hidden the slower sweep covers it. */
async function refreshActiveTaskGitStatus(): Promise<void> {
  const taskId = store.activeTaskId;
  if (!taskId || !isWindowVisible()) return;
  await refreshTaskGitStatus(taskId);
}

/** Refresh git status for a single task (e.g. after agent exits). */
export function refreshTaskStatus(taskId: string): void {
  refreshTaskGitStatus(taskId, { invalidateExisting: true });
}

let allTasksTimer: ReturnType<typeof setInterval> | null = null;
let activeTaskTimer: ReturnType<typeof setInterval> | null = null;
let stopTurnEndRefresh: (() => void) | null = null;
let lastPollingTaskCount = 0;

// Agents restored on start go idle within moments of each other, each in its
// own update, so turn-end refreshes queue for a few slots, as the sweep batches.
const TURN_END_SLOTS = 4;
const turnEndQueue: string[] = [];
let turnEndInFlight = 0;

function drainTurnEndQueue(): void {
  while (turnEndInFlight < TURN_END_SLOTS) {
    const taskId = turnEndQueue.shift();
    if (taskId === undefined) return;
    turnEndInFlight++;
    void refreshTaskGitStatus(taskId).finally(() => {
      turnEndInFlight--;
      drainTurnEndQueue();
    });
  }
}

/** Agents commit at the end of a turn, so refresh then: otherwise a finished
 *  task shows `idle` until the next background sweep, up to two minutes away. */
function watchTurnEnds(): () => void {
  return createRoot((dispose) => {
    let working = new Set<string>();
    createEffect(() => {
      const next = new Set(store.taskOrder.filter((taskId) => isTaskWorking(taskId)));
      untrack(() => {
        for (const taskId of working) {
          // A queued refresh reads the task when it runs, so one serves.
          if (!next.has(taskId) && !turnEndQueue.includes(taskId)) turnEndQueue.push(taskId);
        }
        drainTurnEndQueue();
      });
      working = next;
    });
    return () => {
      turnEndQueue.length = 0;
      dispose();
    };
  });
}

function computeAllTasksInterval(): number {
  const taskCount = store.taskOrder.length;
  return Math.min(120_000, 30_000 + Math.max(0, taskCount - 3) * 5_000);
}

export function startTaskStatusPolling(): void {
  if (allTasksTimer || activeTaskTimer) return;
  // One sample for all terminals, including tasks whose panes are off screen.
  let samplingShells = false;
  const refresh = async () => {
    void refreshActiveTaskGitStatus();
    if (
      samplingShells ||
      !store.taskOrder.some((id) => store.tasks[id]?.shellAgentIds.length || store.terminals[id])
    )
      return;
    samplingShells = true;
    const timer = activeTaskTimer;
    try {
      const ids = await invoke<string[]>(IPC.ListBusyShellIds);
      if (timer === activeTaskTimer)
        setBusyShells(reconcile(Object.fromEntries(ids.map((id) => [id, true]))));
    } catch (error) {
      logWarn('tasks.shell', 'Could not sample terminal activity', { error });
    } finally {
      samplingShells = false;
    }
  };
  activeTaskTimer = setInterval(refresh, 5_000);
  // Scale interval: 30s base + 5s per additional task beyond 3
  lastPollingTaskCount = store.taskOrder.length;
  allTasksTimer = setInterval(refreshAllTaskGitStatus, computeAllTasksInterval());
  stopTurnEndRefresh = watchTurnEnds();
  // Run once immediately
  refresh();
  refreshAllTaskGitStatus();
}

/** Call when tasks are added/removed to recalculate the all-tasks polling interval. */
export function rescheduleTaskStatusPolling(): void {
  if (!allTasksTimer) return;
  const currentCount = store.taskOrder.length;
  if (currentCount === lastPollingTaskCount) return;
  lastPollingTaskCount = currentCount;
  clearInterval(allTasksTimer);
  allTasksTimer = setInterval(refreshAllTaskGitStatus, computeAllTasksInterval());
}

export function stopTaskStatusPolling(): void {
  if (allTasksTimer) {
    clearInterval(allTasksTimer);
    allTasksTimer = null;
  }
  if (activeTaskTimer) {
    clearInterval(activeTaskTimer);
    activeTaskTimer = null;
  }
  setBusyShells(reconcile({}));
  stopTurnEndRefresh?.();
  stopTurnEndRefresh = null;
  lastPollingTaskCount = 0;
}
