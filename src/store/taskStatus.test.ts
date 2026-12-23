import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { expectDefined, type MockStoreHarness } from './test-helpers';
import { READY_AGENT_FRAME_FIXTURES } from '../../electron/mcp/agent-frame-fixtures';

// Mock the SolidJS store before importing the module under test.
let mockAutoTrustFolders = false;
let mockActiveTaskId: string | null = null;
let mockTasks: Record<string, unknown> = {};
let mockAgents: Record<string, unknown> = {};
let mockTerminals: Record<string, unknown> = {};
let mockTaskGitStatus: Record<string, unknown> = {};
let mockPrChecks: Record<string, { overall: string; failing: number }> = {};
const core = vi.hoisted(() => ({
  harness: undefined as
    | MockStoreHarness<{
        autoTrustFolders: boolean;
        activeTaskId: string | null;
        tasks: Record<string, unknown>;
        agents: Record<string, unknown>;
        terminals: Record<string, unknown>;
        taskGitStatus: Record<string, unknown>;
      }>
    | undefined,
}));
vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness({
    get autoTrustFolders() {
      return mockAutoTrustFolders;
    },
    set autoTrustFolders(next) {
      mockAutoTrustFolders = next;
    },
    get activeTaskId() {
      return mockActiveTaskId;
    },
    set activeTaskId(next) {
      mockActiveTaskId = next;
    },
    get tasks() {
      return mockTasks;
    },
    set tasks(next) {
      mockTasks = next;
    },
    get agents() {
      return mockAgents;
    },
    set agents(next) {
      mockAgents = next;
    },
    get terminals() {
      return mockTerminals;
    },
    set terminals(next) {
      mockTerminals = next;
    },
    get taskGitStatus() {
      return mockTaskGitStatus;
    },
    set taskGitStatus(next) {
      mockTaskGitStatus = next;
    },
  });
  return core.harness.moduleMock();
});

// Mock IPC so tryAutoTrust's invoke call doesn't hit Electron.
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./pr-checks-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pr-checks-state')>()),
  getPrChecks: (taskId: string) => mockPrChecks[taskId],
}));

// Stub SolidJS reactive primitives — tests run outside a reactive root.
vi.mock('solid-js', () => {
  function createSignal<T>(initial: T): [() => T, (v: T | ((prev: T) => T)) => void] {
    let value = initial;
    const getter = () => value;
    const setter = (v: T | ((prev: T) => T)) => {
      value = typeof v === 'function' ? (v as (prev: T) => T)(value) : v;
    };
    return [getter, setter];
  }
  return {
    createSignal,
    createEffect: vi.fn(),
    createRoot: vi.fn(),
    onMount: vi.fn(),
    onCleanup: vi.fn(),
    untrack: (fn: () => unknown) => fn(),
    // task-branch.ts (imported transitively via taskStatus.ts) calls batch.
    batch: (fn: () => unknown) => fn(),
  };
});

import { invoke } from '../lib/ipc';
import { setStore } from './core';
import {
  stripAnsi,
  normalizeForComparison,
  normalizeCurrentFrame,
  looksLikeQuestion,
  isTrustQuestionAutoHandled,
  isAgentTrustQuestionAutoHandled,
  isAutoTrustSettling,
  isAgentAskingQuestion,
  isAgentBracketedPasteEnabled,
  getTaskAttentionState,
  getTaskOpenQuestion,
  getTaskOpenQuestions,
  getTaskDotStatus,
  taskNeedsAttention,
  markAgentSpawned,
  markAgentOutput,
  isAgentIdle,
  clearAgentActivity,
  forgetAgentOutput,
} from './taskStatus';
import {
  AGENT_HOOK_STALE_MS,
  applyAgentActivityObservation,
  applyAgentHookEvent,
  getAgentHookStatus,
} from './agentHookStatus';
import {
  getTaskActivityTooltip,
  isTaskTerminalAsking,
  isTaskTerminalBusy,
  isTaskWorking,
  markAgentBusy,
} from './taskStatus';
import { isTaskUnread, markTaskRead } from './agentHookStatus';
import {
  beginKeepWarmPing,
  endKeepWarmPing,
  forgetKeepWarmPing,
  resetKeepWarmPings,
} from './keep-warm-flight';
import { canvasActivationInput } from './canvas-activation';
import { activationBlocker } from '../investigation/live-activation';
import { activityLine } from '../components/board/task-state';
import type { Task } from './types';

const CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG = [
  ' WebFetch(domain:registry.npmjs.org),',
  ' WebFetch(domain:api.github.com), and',
  ' WebFetch(domain:github.com)',
  ' These will apply without asking. Only proceed if you trust this',
  ' configuration.',
  '',
  ' Security guide',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\r\n');

// The same dialog redrawn after the user presses an arrow key.
const CLAUDE_DECLINE_DIALOG_ARROW_REDRAW = CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG.replace(
  ' ❯ No, exit\r\n   Yes, I trust this folder',
  '   No, exit\r\n ❯ Yes, I trust this folder',
);

const CLAUDE_TRUST_DIALOG = [
  ' Do you trust the files in this folder?',
  '',
  ' ❯ 1. Yes, proceed',
  '   2. No, exit',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\r\n');

// Raw output of Claude Code 2.1.356 in a new worktree. It moves the cursor between
// words, so the text reads "Trustthisrepository?" once ANSI codes are stripped.
const CLAUDE_REPOSITORY_TRUST_DIALOG = [
  '\x1b[2G\x1b[38;2;255;193;7m\x1b[1mTrust\x1b[8Gthis\x1b[13Grepository?\x1b[22m\x1b[39m\r',
  '\r',
  '\x1b[2G\x1b[1m/repo\x1b[22m\r',
  '\r',
  '\x1b[2GFiles\x1b[8Ghere\x1b[13Gcan\x1b[17Grun\x1b[21Gcode\x1b[26Gwithout\x1b[34Gasking.\r',
  '\r',
  '\x1b[2G\x1b[38;2;177;185;249m❯\x1b[4GNo,\x1b[8Gexit\x1b[39m\r',
  '\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Grepository\r',
  '\r',
  '\x1b[2Genter\x1b[8Gto\x1b[11Gconfirm\x1b[19G·\x1b[21Gesc\x1b[25Gto\x1b[28Gcancel\r',
  '\x1b[1C\x1b[4A',
].join('\n');

function enterWasSent(): boolean {
  return vi
    .mocked(invoke)
    .mock.calls.some(([, args]) => (args as { data?: unknown } | undefined)?.data === '\r');
}

function setMockTask(taskId: string, overrides: Record<string, unknown> = {}): void {
  mockTasks[taskId] = {
    id: taskId,
    name: taskId,
    agentIds: [],
    shellAgentIds: [],
    ...overrides,
  };
}

function setMockAgent(agentId: string, overrides: Record<string, unknown> = {}): void {
  mockAgents[agentId] = {
    id: agentId,
    status: 'running',
    exitCode: null,
    signal: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  const harness = expectDefined(core.harness, 'mock store harness');
  harness.reset(harness.state());
  vi.mocked(invoke).mockClear();
  vi.mocked(setStore).mockClear();
  mockAutoTrustFolders = false;
  mockActiveTaskId = 'task-1';
  mockTasks = {};
  mockAgents = {};
  mockTerminals = {};
  mockTaskGitStatus = {};
  mockPrChecks = {};
});

afterEach(() => {
  for (const agentId of ['agent-1', 'agent-2', 'agent-3', 'shell-1']) {
    clearAgentActivity(agentId);
  }
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// stripAnsi
// ---------------------------------------------------------------------------
describe('stripAnsi', () => {
  it('removes CSI color codes', () => {
    expect(stripAnsi('\x1b[32mgreen\x1b[0m')).toBe('green');
  });

  it('removes OSC sequences', () => {
    expect(stripAnsi('\x1b]0;title\x07text')).toBe('text');
  });

  it('returns plain text unchanged', () => {
    expect(stripAnsi('hello world')).toBe('hello world');
  });

  it('removes cursor-positioning sequences that cause TUI garbling', () => {
    // Ink-style cursor positioning: ESC[row;colH moves cursor
    const garbled = '\x1b[1;1HI\x1b[1;2Htrust\x1b[1;8Hthis\x1b[1;13Hfolder';
    expect(stripAnsi(garbled)).toBe('Itrustthisfolder');
  });
});

// ---------------------------------------------------------------------------
// normalizeForComparison
// ---------------------------------------------------------------------------
describe('normalizeForComparison', () => {
  it('strips ANSI and collapses whitespace', () => {
    expect(normalizeForComparison('\x1b[32m  hello   world  \x1b[0m')).toBe('hello world');
  });

  it('removes control characters', () => {
    expect(normalizeForComparison('hello\x00\x01world')).toBe('helloworld');
  });
});

// ---------------------------------------------------------------------------
// normalizeCurrentFrame
// ---------------------------------------------------------------------------
describe('normalizeCurrentFrame', () => {
  it('falls back to full content when no frame-start marker present', () => {
    expect(normalizeCurrentFrame('hello world')).toBe('hello world');
  });

  it('extracts content from the last \\x1b[H (cursor home)', () => {
    const ESC = '\x1b';
    const tail = `old content${ESC}[H${ESC}[2Knew frame content`;
    // The last cursor-home is just before "new frame content".
    expect(normalizeCurrentFrame(tail)).toBe('new frame content');
  });

  it('extracts content from the last \\x1b[1;1H (cursor to row 1)', () => {
    const ESC = '\x1b';
    const render = (text: string) => `${ESC}[1;1H${ESC}[2K${text}${ESC}[2;1H${ESC}[2K status bar`;
    const tail = render('frame A') + render('frame B');
    // Should only see frame B's content.
    expect(normalizeCurrentFrame(tail)).toBe('frame B status bar');
  });

  it('returns the same value for consecutive redraws of identical content', () => {
    // This is the key property: Copilot CLI redraws the same screen on every
    // frame using cursor positioning.  The normalized current-frame content must
    // be identical across redraws so the stability-check snapshot comparison
    // passes and the initial prompt auto-send can fire.
    const ESC = '\x1b';
    const frame = `${ESC}[1;1H${ESC}[2K╭──────╮${ESC}[2;1H${ESC}[2K│ ${ESC}[36m❯${ESC}[39m │${ESC}[3;1H${ESC}[2K╰──────╯${ESC}[4;1H${ESC}[2K Mode: interactive`;
    const tail1 = frame;
    const tail2 = frame + frame; // second identical redraw appended
    expect(normalizeCurrentFrame(tail1)).toBe(normalizeCurrentFrame(tail2));
  });
});

// ---------------------------------------------------------------------------
// looksLikeQuestion
// ---------------------------------------------------------------------------
describe('looksLikeQuestion', () => {
  it("detects Codex's update menu, which has no question mark (#336)", () => {
    const tail = [
      '› Ask Codex to do anything',
      '? for shortcuts',
      'Update available · 0.166.0 → 99.0.0',
      '› 1. Update now (runs `npm install -g @openai/codex`)',
      '2. Skip',
      '3. Skip until next version',
      'enter continue · esc skip',
    ].join('\n');
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('does not take prose about a trusted repository for a question', () => {
    expect(looksLikeQuestion('● The key is only read from a trusted GitHub repository.')).toBe(
      false,
    );
  });

  it("does not join Codex's update notice and its footer into one question", () => {
    // Codex 0.167.2 at start, drawn row by row with cursor moves; the prompt row
    // was drawn earlier and is not repainted, so only the redrawn rows follow.
    const frame = [
      '\x1b[1;3H│ ✨ Update available! 0.167.2 -> 0.170.0 │',
      '\x1b[2;3H│ See https://github.com/openai/codex for installation │',
      '\x1b[5;3H>_ OpenAI Codex (v0.167.2)',
      '\x1b[22;3HGPT-6-Luna default · /home/user/tmp/pc-demo…',
      '\x1b[23;3H← for agents · ? for shortcuts     ⚠ 1 warning · f2 to view',
    ].join('');
    expect(looksLikeQuestion(frame)).toBe(false);
    // A question wrapped onto the next row still counts.
    expect(looksLikeQuestion(`${frame}\x1b[8;3HAllow writing outside the`)).toBe(false);
    expect(looksLikeQuestion(`${frame}\x1b[8;3HAllow writing outside the\x1b[9;3Hworkspace?`)).toBe(
      true,
    );
    // Codex draws a row word by word, each word with its own cursor move.
    expect(
      looksLikeQuestion(
        `${frame}\x1b[8;3HAllow\x1b[8;9Hwriting outside the\x1b[9;3Hworkspace\x1b[9;13H?`,
      ),
    ).toBe(true);
    // Rows a partial repaint draws apart do not join: a progress row and the footer.
    expect(looksLikeQuestion(`${frame}\x1b[8;3HWaiting to continue\x1b[23;3H? for shortcuts`)).toBe(
      false,
    );
    // A question that fits on one of those rows still counts.
    expect(looksLikeQuestion(`${frame}\x1b[8;3HWould you like to run the following command?`)).toBe(
      true,
    );
  });

  it('detects the update menu with spaces lost in a cursor-positioned redraw', () => {
    expect(looksLikeQuestion('›1.Updatenow(runs`npm install -g @openai/codex`)2.Skip')).toBe(true);
  });

  it('detects Y/n confirmation prompt', () => {
    expect(looksLikeQuestion('Install packages? [Y/n] ')).toBe(true);
  });

  it('detects y/N confirmation prompt', () => {
    expect(looksLikeQuestion('Continue? [y/N] ')).toBe(true);
  });

  it('keeps a hookless task waiting on a confirmation drawn below an old prompt', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1');
    const encode = (text: string) => new TextEncoder().encode(text);
    markAgentOutput('agent-1', encode('❯\r\n'), 'task-1');
    markAgentOutput('agent-1', encode('Continue? [Y/n] '), 'task-1');
    vi.advanceTimersByTime(16_000);
    expect(getTaskAttentionState('task-1')).toBe('needs_input');

    markAgentOutput('agent-1', encode('\r\n❯ '), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('idle');
  });

  it('detects normal trust dialog with spaces', () => {
    expect(looksLikeQuestion('Do you trust this folder?')).toBe(true);
  });

  it('detects TUI-garbled trust dialog without word boundaries', () => {
    // After ANSI stripping, TUI text runs together
    expect(looksLikeQuestion('❯1.Yes,Itrustthisfolder')).toBe(true);
  });

  it('detects "trust.*folder" pattern in garbled text', () => {
    expect(looksLikeQuestion('Doyoutrustthisfolder?')).toBe(true);
  });

  it('returns false for bare prompt marker', () => {
    expect(looksLikeQuestion('❯ ')).toBe(false);
    expect(looksLikeQuestion('❯')).toBe(false);
  });

  it('returns false for bare prompt marker preceded by old trust text', () => {
    // When the trust dialog has been answered and the agent shows its real prompt,
    // the last line is a bare ❯ — should NOT be treated as a question.
    const tail = 'Do you trust this folder?\n❯ ';
    expect(looksLikeQuestion(tail)).toBe(false);
  });

  it('returns false when prompt marker is not on the last line (footer below prompt)', () => {
    // Copilot CLI renders a status bar / footer after the ❯ input cursor, so ❯
    // ends up one line above the last non-empty line.  Should still clear state.
    const tail =
      'Would you like to initialize Copilot instructions?\n❯ \nMode: interactive | Claude Sonnet 4.5';
    expect(looksLikeQuestion(tail)).toBe(false);
  });

  it('returns false when a shell prompt appears after earlier question text', () => {
    expect(looksLikeQuestion('Continue? [Y/n]\n$ ')).toBe(false);
  });

  it('returns false when prompt marker has a deep multi-line footer below it (Codex CLI layout)', () => {
    // Codex CLI renders a multi-line help bar (separator + shortcuts + separator)
    // below the › prompt, pushing it 4+ lines from the end.
    const tail =
      'Would you like to proceed?\n' +
      '›\n' +
      '──────────────────────────────\n' +
      '  ↑↓ history  ctrl+c cancel  \n' +
      '──────────────────────────────\n';
    expect(looksLikeQuestion(tail)).toBe(false);
  });

  it('returns false when prompt marker is at end of TUI-garbled line', () => {
    // Copilot CLI cursor-positioning can concatenate the init suggestion and the ❯
    // input cursor onto the same stripped line when no actual newlines are used.
    const tail = 'Would you like to initialize Copilot instructions?❯ ';
    expect(looksLikeQuestion(tail)).toBe(false);
  });

  it('returns true for trust dialog content ending with ❯ (buffer truncation mid-frame)', () => {
    // When the PTY buffer captures a Copilot CLI frame mid-write, the tail can
    // end with the selection cursor ❯ before the surrounding text arrives.
    // The bare-❯ end-of-line check must NOT suppress trust dialogs.
    // Trust patterns are checked first and win when there is no bare-❯-only line.
    const tail =
      'Confirm folder trust  Do you trust the files in this folder?  ❯ 1. Yes  2. Yes, and remember  3. No (Esc)❯';
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns true for trust dialog via raw-text fast path (no screen-clear, dense ANSI)', () => {
    // Raw-text fast path: "confirm folder trust" must be found even when there is no
    // \x1b[2J and the text is wrapped in heavy color codes — as long as ANSI codes
    // appear AROUND words, not inside them (which is always the case in Ink TUI).
    const ESC = '\x1b';
    const tail =
      `${ESC}[1;1H${ESC}[2K${ESC}[1m╭───────────────────────────╮${ESC}[0m` +
      `${ESC}[2;1H${ESC}[2K${ESC}[1m│${ESC}[0m ${ESC}[33mConfirm folder trust${ESC}[0m ${ESC}[1m│${ESC}[0m` +
      `${ESC}[3;1H${ESC}[2K${ESC}[1m│${ESC}[0m Do you trust the files?    ${ESC}[1m│${ESC}[0m` +
      `${ESC}[4;1H${ESC}[2K${ESC}[1m│${ESC}[0m ${ESC}[36m❯${ESC}[39m Yes  No              ${ESC}[1m│${ESC}[0m`;
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns true for trust dialog rendered as single TUI string ending with ❯', () => {
    // Copilot CLI cursor-positioning collapses everything to one string.
    // Even if that string ends with ❯ (buffer cut mid-frame), trust content
    // triggers the trust fast-path and returns true.
    const ESC = '\x1b';
    const tail =
      `${ESC}[?1049h` +
      `${ESC}[5;1H${ESC}[2K│ Confirm folder trust │` +
      `${ESC}[9;1H${ESC}[2K│ Do you trust the files in this folder? │` +
      `${ESC}[11;1H${ESC}[2K│ ${ESC}[36m❯${ESC}[39m`; // truncated mid-frame: no closing border written yet
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns false after screen clear even when old question text precedes it', () => {
    // Full-screen TUI agents (Copilot CLI) emit \x1b[2J before every redraw.
    // Old question text from a previous render must not survive into the
    // next analysis window once the screen has been cleared and redrawn.
    const ESC = '\x1b';
    const screenClear = `${ESC}[2J`;
    // Simulate: init dialog rendered, then screen cleared, then idle prompt redrawn.
    const tail =
      `│ Would you like to initialize Copilot instructions? │\r\n│ ❯ Yes  No │\r\n` +
      screenClear +
      `│ ❯                                                  │\r\n` +
      `─── Mode: interactive | Model: claude-sonnet-4.5 ───\r\n`;
    expect(looksLikeQuestion(tail)).toBe(false);
  });

  it('returns true when last screen clear is mid-redraw (empty post-clear content)', () => {
    // Ink TUI emits \x1b[2J at the START of each redraw, before writing text.
    // If the tail buffer was captured right after the clear but before the new
    // render's text was written, the post-clear content is empty.  In this case
    // looksLikeQuestion must fall back to the previous complete render to avoid
    // a false negative that lets auto-send fire into the active dialog.
    const ESC = '\x1b';
    const screenClear = `${ESC}[2J`;
    const cursorPos = `${ESC}[H`; // \x1b[H — cursor home, no visible content
    // Previous render: trust dialog. Latest render: just started (post-clear empty).
    const tail = `Confirm folder trust\r\n❯ Yes\r\nNo\r\n` + screenClear + cursorPos; // latest render not yet written
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns true for active question after screen clear', () => {
    // A real permission dialog emitted *after* a screen clear must still be flagged.
    const ESC = '\x1b';
    const screenClear = `${ESC}[2J`;
    const tail =
      `some earlier output\r\n` + screenClear + `Would you like to allow this action? [Y/n] `;
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns false for empty input', () => {
    expect(looksLikeQuestion('')).toBe(false);
  });

  it('detects "Do you want to" pattern', () => {
    expect(looksLikeQuestion('Do you want to continue?')).toBe(true);
  });

  it('detects "Would you like to" pattern', () => {
    expect(looksLikeQuestion('Would you like to proceed?')).toBe(true);
  });

  it('detects "Are you sure" pattern', () => {
    expect(looksLikeQuestion('Are you sure you want to delete?')).toBe(true);
  });

  it('detects Copilot CLI "Confirm folder trust" dialog header', () => {
    expect(looksLikeQuestion('Confirm folder trust\n❯ Yes  No')).toBe(true);
  });

  it('detects Copilot CLI trust dialog rendered via cursor-positioning (no newlines)', () => {
    // Copilot CLI (Ink TUI) uses cursor-positioning sequences (\x1b[N;1H) and
    // line-erase (\x1b[2K) instead of \r\n.  After ANSI stripping the entire
    // dialog collapses to one long string.  The question text ("Do you trust
    // the files in this folder?") is in the MIDDLE of the visible output, not
    // within the last 500 chars.  We must NOT use slice(-500).
    const ESC = '\x1b';
    // Simulate Copilot CLI's actual rendering: cursor-positioned lines, no \r\n
    const buildLine = (row: number, content: string) => `${ESC}[${row};1H${ESC}[2K${content}`;
    const tail =
      `${ESC}[?1049h` + // enter alt screen
      buildLine(
        1,
        '╭──────────────────────────────────────────────────────────────────────────────╮',
      ) +
      buildLine(
        2,
        '│ GitHub Copilot v1.0.15                                                       │',
      ) +
      buildLine(
        3,
        '╰──────────────────────────────────────────────────────────────────────────────╯',
      ) +
      buildLine(
        4,
        '╭──────────────────────────────────────────────────────────────────────────────╮',
      ) +
      buildLine(
        5,
        '│ Confirm folder trust                                                         │',
      ) +
      buildLine(
        6,
        '│ ─────────────────────────────────────────────────────────────────────────── │',
      ) +
      buildLine(
        7,
        '│ /some/project/path                                                           │',
      ) +
      buildLine(
        8,
        '│                                                                              │',
      ) +
      buildLine(
        9,
        '│ Do you trust the files in this folder?                                       │',
      ) +
      buildLine(
        10,
        '│                                                                              │',
      ) +
      buildLine(
        11,
        `│ ${ESC}[36m❯ 1. Yes${ESC}[39m                                                                     │`,
      ) +
      buildLine(
        12,
        '│   2. Yes, and remember this folder for future sessions                      │',
      ) +
      buildLine(
        13,
        '│   3. No (Esc)                                                               │',
      ) +
      buildLine(
        14,
        '╰──────────────────────────────────────────────────────────────────────────────╯',
      );
    expect(looksLikeQuestion(tail)).toBe(true);
  });

  it('returns false for normal output without questions', () => {
    expect(looksLikeQuestion('Building project...\nCompiling files...')).toBe(false);
  });

  it('clears once the agent returns to its main prompt in a \\r-separated TUI frame', () => {
    // Regression for the permanently-uneditable prompt box.  Claude/Codex redraw
    // with lone \r between lines, which this function's \r?\n line-split does NOT
    // break — so stale question prose and the bare ❯ collapse into a single line
    // and the bare-❯ suppression misses it.  Pre-fix this returned true and, once
    // the agent went idle, latched the textarea disabled forever.  The shared
    // readiness detector splits on lone \r and recognises the ❯, so it clears.
    const idleFrame = [
      'Would you like me to continue with the refactor?',
      '❯',
      'opus · /Users/x/proj · ctx:24k/200k',
    ].join('\r');
    expect(looksLikeQuestion(idleFrame)).toBe(false);
  });

  it('clears when a deep status footer pushes the bare ❯ past the last-8-line window', () => {
    // The legacy bare-❯ suppression only scans the last 8 non-empty lines; a
    // multi-line footer below the prompt hid the ❯ from it.  chunkContainsAgentPrompt
    // scans the last ~1000 chars, so it still finds the prompt and clears.
    const idleFrame = [
      'Do you want to refactor the auth module?',
      '❯',
      'status line 1',
      'status line 2',
      'status line 3',
      'status line 4',
      'status line 5',
      'status line 6',
      'status line 7',
      'status line 8',
    ].join('\n');
    expect(looksLikeQuestion(idleFrame)).toBe(false);
  });

  it('still detects a live selection dialog even though it renders a ❯ cursor', () => {
    // Safety guard: the ❯ in a live selection is followed by option text
    // ("❯ 1. Yes"), so it is NOT the bare main prompt.  chunkContainsAgentPrompt
    // returns not-ready and the question must stay detected (box stays guarded).
    const liveDialog = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n');
    expect(looksLikeQuestion(liveDialog)).toBe(true);
  });

  it('detects a Claude permission dialog drawn over the empty input box it replaced', () => {
    // #259: Claude keeps its empty `❯` input box on screen while it works, then
    // redraws in place (erase-line + cursor-up, no screen clear) to show the
    // permission dialog. The replaced frame's bare `❯` stays in the tail.
    const workingFrame = [
      '⏺ Bash(npm test)',
      '  ⎿  Running…',
      '',
      '✻ Cogitating… (esc to interrupt)',
      '',
      '─'.repeat(60),
      '❯ ',
      '─'.repeat(60),
      '  ⏵⏵ accept edits on (shift+tab to cycle)',
    ].join('\r\n');
    const redraw = '\x1b[2K\x1b[1A'.repeat(8) + '\x1b[2K\x1b[G';
    const dialogFrame = [
      '⏺ Bash(npm test)',
      '',
      '─'.repeat(60),
      ' Bash command',
      '',
      '   npm run test:unit -- src/store/taskStatus.test.ts --reporter=verbose',
      '   Run the task status tests',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for npm test commands in /home/user/project",
      '   3. No, and tell Claude what to do differently (esc)',
    ].join('\r\n');
    expect(looksLikeQuestion(workingFrame + redraw + dialogFrame)).toBe(true);
  });

  it('ignores an answered Claude permission dialog once the input box is back', () => {
    const answered = [
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   3. No, and tell Claude what to do differently (esc)',
      '\x1b[2K\x1b[1A'.repeat(3),
      '⏺ Bash(npm test)',
      '  ⎿  Tests passed',
      '',
      '─'.repeat(60),
      '❯ ',
      '─'.repeat(60),
      '  ? for shortcuts',
    ].join('\r\n');
    expect(looksLikeQuestion(answered)).toBe(false);
  });

  it('ignores an answered Claude permission dialog once the input box holds typed text', () => {
    const answered = [
      '─'.repeat(60),
      '❯ ',
      '─'.repeat(60),
      '\x1b[2K\x1b[1A'.repeat(3),
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   3. No, and tell Claude what to do differently (esc)',
      '\x1b[2K\x1b[1A'.repeat(3),
      '⏺ Bash(npm test)',
      '  ⎿  Tests passed',
      '',
      '✻ Cogitating… (esc to interrupt)',
      '─'.repeat(60),
      '❯ also update the docs',
      '─'.repeat(60),
      '  ? for shortcuts',
    ].join('\r\n');
    expect(looksLikeQuestion(answered)).toBe(false);
  });

  it('ignores trust words in a Claude reply once its prompt is redrawn', () => {
    // Recorded from Claude Code 2.1.308 with the reply words swapped: spaces
    // are cursor moves, and the prompt follows a lone \r on the status line.
    const idle =
      '\x1b[2C\x1b[10AI\x1b[3Gchecked\x1b[11Gthe\x1b[15Gtrust\x1b[21Gsettings' +
      '\x1b[30Gfor\x1b[34Gthis\x1b[39Gworktree\x1b[48Gfolder.\r\r\n' +
      '\r\n'.repeat(9) +
      '\x1b[2C\x1b[5A\x1b[?25h\x1b[?25l\x1b[2D\x1b[5B\r\x1b[8A' +
      '\x1b[38;2;153;153;153m✻\x1b[3GChurned for 1s · done 8:56 PM\r\x1b[3B\x1b[39m❯\xa0\r\r\n' +
      '\r\n'.repeat(4) +
      '\x1b[2C\x1b[5A\x1b[?25h\x1b[?25l\x1b[2D\x1b[5B\r\x1b[2C\x1b[2A80% 134k · Haiku 5.5 med\r\r\n';
    expect(looksLikeQuestion(idle)).toBe(false);
  });

  it('ignores an answered startup trust dialog once Claude idles after a turn', () => {
    const idle =
      '❯\x1b[4GNo,\x1b[8Gexit\r\r\n\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder\r\r\n' +
      '\x1b[2C\x1b[10ADone.\r\r\n' +
      '\x1b[8A✻\x1b[3GChurned for 1s · done 8:56 PM\r\x1b[3B❯\xa0\r\r\n';
    expect(looksLikeQuestion(idle)).toBe(false);
  });

  it('still detects a permission dialog drawn after an idle Claude prompt', () => {
    const asking =
      '✻\x1b[3GChurned for 1s · done 8:56 PM\r\x1b[3B❯\xa0\r\r\n' +
      ' Do you want to allow this edit?\r\n ❯ 1. Yes\r\n   2. No\r\n';
    expect(looksLikeQuestion(asking)).toBe(true);
  });

  it.each([
    'Would you like me to continue with the docs?',
    'The installer printed: Continue? [Y/n]',
    'Installer output:\r\n' + 'line of output\r\n'.repeat(100) + 'Continue? [Y/n]',
  ])('keeps an idle agent quiet when history is inserted above its composer: %s', (reply) => {
    // Renderers that insert history above an unchanged composer (Codex's
    // scroll-region inserts) emit the reply after the prompt in the stream.
    const idle = [
      '› ',
      '  gpt-5.5 · ~/project',
      '\x1b[1;20r\x1b[20;1H',
      `• ${reply}`,
      '\x1b[r',
    ].join('\r\n');
    expect(looksLikeQuestion(idle)).toBe(false);
    expect(looksLikeQuestion(idle + '\r\nContinue? [Y/n]')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// isTrustQuestionAutoHandled
// ---------------------------------------------------------------------------
describe('isTrustQuestionAutoHandled', () => {
  it('returns false when autoTrustFolders is disabled', () => {
    mockAutoTrustFolders = false;
    expect(isTrustQuestionAutoHandled('Do you trust this folder?\n❯ Yes')).toBe(false);
  });

  it('returns true for trust dialog when autoTrustFolders is enabled', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Do you trust this folder?\n❯ Yes')).toBe(true);
  });

  it('returns false for a trust dialog whose options are not rendered yet', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Do you trust this folder?')).toBe(false);
    expect(isTrustQuestionAutoHandled('Do you trust this folder?\n❯ ')).toBe(false);
  });

  it('returns true for TUI-garbled trust dialog when autoTrustFolders is enabled', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('❯1.Yes,Itrustthisfolder')).toBe(true);
  });

  it('returns true for Copilot CLI "Confirm folder trust" dialog when autoTrustFolders is enabled', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Confirm folder trust\n❯ Yes  No')).toBe(true);
  });

  it('returns true for garbled Copilot CLI trust dialog when autoTrustFolders is enabled', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Confirmfoldertrust❯YesNo')).toBe(true);
  });

  it('returns false when exclusion keywords are present', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Do you trust deleting this folder?')).toBe(false);
  });

  it('returns false for non-trust questions even with autoTrust enabled', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Do you want to continue? [Y/n]')).toBe(false);
  });

  it('does not false-positive on exclusion keywords in garbled text', () => {
    // "forkeyboardshortcuts" contains "key" but \b prevents matching
    mockAutoTrustFolders = true;
    const garbled = '?forkeyboardshortcuts\nDoyoutrustthisfolder?\n❯1.Yes';
    expect(isTrustQuestionAutoHandled(garbled)).toBe(true);
  });

  it('returns false when the dialog cursor is on the decline option', () => {
    // Claude focuses "No, exit" when project settings grant permissions.
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled(CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG)).toBe(false);
    expect(isTrustQuestionAutoHandled('❯Noexit\nYes,Itrustthisfolder')).toBe(false);
  });

  it('returns false when "password" exclusion keyword is present', () => {
    mockAutoTrustFolders = true;
    expect(isTrustQuestionAutoHandled('Do you trust this folder? Enter password:')).toBe(false);
  });

  it('returns true for forced coordinator subtask trust dialogs when global auto-trust is off', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: true,
    });
    setMockAgent('agent-1', { status: 'running' });
    markAgentOutput('agent-1', new TextEncoder().encode('startup'), 'task-1');

    expect(isAgentTrustQuestionAutoHandled('agent-1', 'Do you trust this folder?\n❯ Yes')).toBe(
      true,
    );
  });

  it('returns false for non-forced agent trust dialogs when global auto-trust is off', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: false,
    });
    setMockAgent('agent-1', { status: 'running' });
    markAgentOutput('agent-1', new TextEncoder().encode('startup'), 'task-1');

    expect(isAgentTrustQuestionAutoHandled('agent-1', 'Do you trust this folder?\n❯ Yes')).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// isAutoTrustSettling
// ---------------------------------------------------------------------------
describe('isAutoTrustSettling', () => {
  it('returns false for unknown agent', () => {
    expect(isAutoTrustSettling('unknown-agent')).toBe(false);
  });

  it('returns true during auto-trust pending phase', () => {
    mockAutoTrustFolders = true;
    markAgentSpawned('agent-1');

    // Feed trust dialog output to trigger tryAutoTrust via markAgentOutput
    const trustDialog = new TextEncoder().encode(CLAUDE_TRUST_DIALOG);
    markAgentOutput('agent-1', trustDialog, 'task-1');

    // The 50ms timer is now pending — settling should be true
    expect(isAutoTrustSettling('agent-1')).toBe(true);
  });

  it('returns true during cooldown after auto-trust fires', () => {
    mockAutoTrustFolders = true;
    markAgentSpawned('agent-1');

    const trustDialog = new TextEncoder().encode(CLAUDE_TRUST_DIALOG);
    markAgentOutput('agent-1', trustDialog, 'task-1');

    // Advance past the 50ms auto-trust timer
    vi.advanceTimersByTime(60);

    // Now in cooldown (3s) and settling (1s) — should still be true
    expect(isAutoTrustSettling('agent-1')).toBe(true);
  });

  it('remains true after settle period lapses while cooldown is still active', () => {
    // The 3s cooldown outlasts the 1s settle period.  isAutoTrustSettling
    // should still return true because isAutoTrustPending (cooldown) is true.
    mockAutoTrustFolders = true;
    markAgentSpawned('agent-1');

    const trustDialog = new TextEncoder().encode(CLAUDE_TRUST_DIALOG);
    markAgentOutput('agent-1', trustDialog, 'task-1');

    // Advance past auto-trust timer (50ms) + past settle (1000ms) but
    // still within cooldown (1000ms).
    vi.advanceTimersByTime(800);

    // Settle period (1s from acceptance at ~50ms) has lapsed, but cooldown
    // (1s) is still active — settling should still report true.
    expect(isAutoTrustSettling('agent-1')).toBe(true);
  });

  it('does not press Enter when the dialog cursor is on the decline option', () => {
    mockAutoTrustFolders = true;
    mockActiveTaskId = 'task-1';
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1');
    markAgentSpawned('agent-1');

    const dialog = new TextEncoder().encode(CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG);
    markAgentOutput('agent-1', dialog, 'task-1');
    vi.advanceTimersByTime(2100);

    expect(invoke).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ data: '\r' }),
    );
    expect(isAutoTrustSettling('agent-1')).toBe(false);
    expect(isAgentAskingQuestion('agent-1')).toBe(true);
  });

  describe('trust dialog focus', () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const screenClear = '\x1b[2J\x1b[H';

    beforeEach(() => {
      mockAutoTrustFolders = true;
      mockActiveTaskId = 'task-1';
      setMockTask('task-1', { agentIds: ['agent-1'] });
      setMockAgent('agent-1');
      markAgentSpawned('agent-1');
    });

    it('presses Enter when the dialog focuses "Yes"', () => {
      markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
      vi.advanceTimersByTime(60);

      expect(enterWasSent()).toBe(true);
    });

    it.each(['', '› Draft text', 'Do you trust this folder?', '❯ Yes'])(
      'waits when a redraw replaces the dialog with %j before Enter',
      (replacement) => {
        markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
        markAgentOutput('agent-1', encode(screenClear + replacement), 'task-1');
        vi.advanceTimersByTime(300);
        expect(enterWasSent()).toBe(false);
      },
    );

    it('ignores a superseded trust dialog during background analysis', () => {
      mockActiveTaskId = 'other';
      const redraw = CLAUDE_TRUST_DIALOG + screenClear + 'Continue? [y/N]';
      markAgentOutput('agent-1', encode(redraw), 'task-1');
      vi.advanceTimersByTime(1_200);
      expect(enterWasSent()).toBe(false);
      expect(isAgentAskingQuestion('agent-1')).toBe(true);
    });

    it('waits through an erase-line split from the rest of a redraw', () => {
      markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
      markAgentOutput('agent-1', encode('\x1b[2K'), 'task-1');
      vi.advanceTimersByTime(60);
      expect(enterWasSent()).toBe(false);
      markAgentOutput('agent-1', encode('\x1b[1A' + CLAUDE_TRUST_DIALOG), 'task-1');
      vi.advanceTimersByTime(300);
      expect(enterWasSent()).toBe(true);
    });

    it('surfaces the dialog if auto-trust is turned off before Enter', () => {
      markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
      mockAutoTrustFolders = false;
      vi.advanceTimersByTime(60);
      expect(enterWasSent()).toBe(false);
      expect(isAgentAskingQuestion('agent-1')).toBe(true);
    });

    it('withdraws a scheduled confirmation when Claude overwrites the dialog in place', () => {
      markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
      markAgentOutput('agent-1', encode('\x1b[2K\x1b[1A'.repeat(3) + 'Continue? [y/N]'), 'task-1');
      vi.advanceTimersByTime(300);
      expect(enterWasSent()).toBe(false);
      expect(isAgentAskingQuestion('agent-1')).toBe(true);
    });

    it('reads the focused option from a ● radio marker, as Gemini CLI draws it', () => {
      const gemini = (marks: [string, string, string]) =>
        [
          ' Do you trust this folder?',
          '',
          ` ${marks[0]} 1. Trust folder (repo)`,
          ` ${marks[1]} 2. Trust parent folder (www)`,
          ` ${marks[2]} 3. Don't trust (esc)`,
        ].join('\r\n');

      markAgentOutput('agent-1', encode(gemini(['●', ' ', ' '])), 'task-1');
      vi.advanceTimersByTime(60);
      expect(enterWasSent()).toBe(true);
    });

    it('treats a ● marker on "Don\'t trust" as a declined dialog', () => {
      markAgentOutput(
        'agent-1',
        encode(" Do you trust this folder?\r\n   1. Trust folder\r\n ● 2. Don't trust (esc)"),
        'task-1',
      );
      vi.advanceTimersByTime(60);
      expect(enterWasSent()).toBe(false);
    });

    it('does not press Enter after an arrow key moves focus off a blocked "No, exit"', () => {
      markAgentOutput('agent-1', encode(CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG), 'task-1');
      vi.advanceTimersByTime(500);
      markAgentOutput(
        'agent-1',
        encode(screenClear + CLAUDE_DECLINE_DIALOG_ARROW_REDRAW),
        'task-1',
      );
      vi.advanceTimersByTime(2_100);

      expect(enterWasSent()).toBe(false);
      expect(isAgentAskingQuestion('agent-1')).toBe(true);
      expect(isAgentTrustQuestionAutoHandled('agent-1', CLAUDE_DECLINE_DIALOG_ARROW_REDRAW)).toBe(
        false,
      );
    });

    it.each(['', screenClear])(
      'remembers a decline after the frame leaves the tail (clear %j)',
      (clear) => {
        markAgentOutput('agent-1', encode(CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG + clear), 'task-1');
        vi.advanceTimersByTime(500);
        // Redraws alone overflow the 16 KB tail while the dialog stays on screen.
        const redraws = (screenClear + CLAUDE_DECLINE_DIALOG_ARROW_REDRAW).repeat(60);
        markAgentOutput('agent-1', encode(redraws), 'task-1');
        vi.advanceTimersByTime(2_100);

        expect(enterWasSent()).toBe(false);
      },
    );

    it('accepts a later dialog once the blocked one has left the tail', () => {
      markAgentOutput('agent-1', encode(CLAUDE_DECLINE_FOCUSED_TRUST_DIALOG), 'task-1');
      vi.advanceTimersByTime(500);
      markAgentOutput('agent-1', encode('Working on it...\r\n'.repeat(1_000)), 'task-1');
      vi.advanceTimersByTime(500);
      markAgentOutput('agent-1', encode(screenClear + CLAUDE_TRUST_DIALOG), 'task-1');
      vi.advanceTimersByTime(60);

      expect(enterWasSent()).toBe(true);
    });

    it('leaves "Trust this repository?" to the user, whichever option is focused', () => {
      const yesFocused = CLAUDE_REPOSITORY_TRUST_DIALOG.replace('❯', ' ').replace(
        '\x1b[4GYes,',
        '\x1b[2G❯\x1b[4GYes,',
      );
      for (const dialog of [CLAUDE_REPOSITORY_TRUST_DIALOG, yesFocused]) {
        markAgentOutput('agent-1', encode(screenClear + dialog), 'task-1');
        vi.advanceTimersByTime(2_100);
        expect(enterWasSent()).toBe(false);
        expect(isAgentAskingQuestion('agent-1')).toBe(true);
        expect(isAgentTrustQuestionAutoHandled('agent-1', dialog)).toBe(false);
      }
    });

    it('waits for the option rows of a partially rendered dialog', () => {
      markAgentOutput('agent-1', encode(' Do you trust the files in this folder?\r\n'), 'task-1');
      vi.advanceTimersByTime(100);
      expect(enterWasSent()).toBe(false);

      markAgentOutput('agent-1', encode(' ❯ 1. Yes, proceed\r\n   2. No, exit\r\n'), 'task-1');
      vi.advanceTimersByTime(300);
      expect(enterWasSent()).toBe(true);
    });

    it('does not press Enter when focus moves to "No, exit" before the delayed accept', () => {
      markAgentOutput('agent-1', encode(CLAUDE_TRUST_DIALOG), 'task-1');
      markAgentOutput(
        'agent-1',
        encode(
          screenClear +
            CLAUDE_TRUST_DIALOG.replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No'),
        ),
        'task-1',
      );
      vi.advanceTimersByTime(2_100);

      expect(enterWasSent()).toBe(false);
    });
  });

  it('returns false after settling period expires', () => {
    mockAutoTrustFolders = true;
    markAgentSpawned('agent-1');

    const trustDialog = new TextEncoder().encode(CLAUDE_TRUST_DIALOG);
    markAgentOutput('agent-1', trustDialog, 'task-1');

    // 50ms timer + 1000ms cooldown + 1000ms settle = 2050ms total
    vi.advanceTimersByTime(2100);

    expect(isAutoTrustSettling('agent-1')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// bracketed paste mode
// ---------------------------------------------------------------------------
describe('isAgentBracketedPasteEnabled', () => {
  it('tracks bracketed paste enable and disable sequences', () => {
    markAgentSpawned('agent-1');
    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(false);

    markAgentOutput('agent-1', new TextEncoder().encode('\x1b[?2004h'), 'task-1');
    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(true);

    markAgentOutput('agent-1', new TextEncoder().encode('\x1b[?2004l'), 'task-1');
    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(false);
  });

  it('uses the last bracketed paste sequence in a chunk', () => {
    markAgentSpawned('agent-1');

    markAgentOutput(
      'agent-1',
      new TextEncoder().encode('\x1b[?2004h redraw \x1b[?2004l exit'),
      'task-1',
    );

    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(false);
  });

  it('tracks bracketed paste sequences split across PTY chunks', () => {
    markAgentSpawned('agent-1');

    markAgentOutput('agent-1', new TextEncoder().encode('\x1b[?20'), 'task-1');
    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(false);

    markAgentOutput('agent-1', new TextEncoder().encode('04h'), 'task-1');
    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(true);
  });

  it('detects bracketed paste sequence before retained tail in a large chunk', () => {
    markAgentSpawned('agent-1');

    markAgentOutput(
      'agent-1',
      new TextEncoder().encode('\x1b[?2004h' + 'x'.repeat(20_000)),
      'task-1',
    );

    expect(isAgentBracketedPasteEnabled('agent-1')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// task attention
// ---------------------------------------------------------------------------
describe('terminal redraw activity', () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const codexPrompt = '\x1b[2K\r› \r\ngpt-5.5 default · /repo/.worktrees/task';

  beforeEach(() => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1');
  });

  it.each([
    ['cursor and focus modes', '\x1b[?25h\x1b[?1004h\x1b[12;3H'],
    ['window title', '\x1b]0;Codex\x07'],
    ['synchronized redraw', '\x1b[?2026h\x1b[?2026l'],
    ['whitespace', '\r\n'],
  ])('keeps an idle agent idle on %s output', (_name, redraw) => {
    markAgentOutput('agent-1', encode(codexPrompt), 'task-1');
    vi.advanceTimersByTime(15_000);

    markAgentOutput('agent-1', encode(redraw), 'task-1');

    expect(isAgentIdle('agent-1')).toBe(true);
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(getTaskAttentionState('task-1')).toBe('idle');
  });

  it('recognizes a Codex prompt redraw above its status footer immediately', () => {
    markAgentSpawned('agent-1');
    markAgentOutput('agent-1', encode(codexPrompt), 'task-1');

    expect(isAgentIdle('agent-1')).toBe(true);
    expect(getTaskDotStatus('task-1')).toBe('waiting');

    markAgentOutput('agent-1', encode('\r\n' + codexPrompt), 'task-1');
    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it.each(['\r\n', '\x1b[24;3H'])(
    'recognizes a fresh Codex composer with a placeholder and help footer (%j)',
    (separator) => {
      markAgentSpawned('agent-1');
      markAgentOutput(
        'agent-1',
        encode(
          'OpenAI Codex' +
            separator +
            '› Ask Codex to do anything' +
            separator +
            '? for shortcuts  100% context left',
        ),
        'task-1',
      );
      expect(isAgentIdle('agent-1')).toBe(true);

      markAgentOutput('agent-1', encode('? for shortcuts  100% context left'), 'task-1');
      expect(isAgentIdle('agent-1')).toBe(true);
    },
  );

  it.each(['Working (2s • esc to interrupt)', 'Starting MCP servers (0/2)'])(
    'keeps the Codex composer busy during %s',
    (status) => {
      markAgentOutput(
        'agent-1',
        encode(status + '\r\n› Ask Codex to do anything\r\n? for shortcuts  100% context left'),
        'task-1',
      );
      expect(isAgentIdle('agent-1')).toBe(false);
    },
  );

  it.each(['', 'Working (2s • esc to interrupt)\r\n', 'Starting MCP servers (0/2)\r\n'])(
    'handles a separately delivered composer footer with status %j',
    (status) => {
      markAgentSpawned('agent-1');
      markAgentOutput('agent-1', encode(status + '› Ask Codex to do anything\r\n'), 'task-1');
      markAgentOutput('agent-1', encode('? for shortcuts  100% context left'), 'task-1');
      expect(isAgentIdle('agent-1')).toBe(status === '');
    },
  );

  it('does not hide a returned prompt behind a trailing cursor-only line', () => {
    markAgentSpawned('agent-1');
    markAgentOutput('agent-1', encode('Done\r\n› \r\n\x1b[?25h'), 'task-1');

    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it('does not extend real activity when only terminal control output follows', () => {
    markAgentOutput('agent-1', encode('Running tests...'), 'task-1');
    vi.advanceTimersByTime(14_000);

    markAgentOutput('agent-1', encode('\x1b[?25h'), 'task-1');
    expect(isAgentIdle('agent-1')).toBe(false);

    vi.advanceTimersByTime(1_000);
    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it('marks new work busy even while an old prompt remains in the output tail', () => {
    markAgentOutput('agent-1', encode(codexPrompt), 'task-1');
    vi.advanceTimersByTime(15_000);

    markAgentOutput('agent-1', encode('\r\nRunning tests...'), 'task-1');

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it('keeps Codex busy when its working indicator accompanies a bare prompt', () => {
    markAgentOutput('agent-1', encode('Working (2s • esc to interrupt)\r\n› '), 'task-1');

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it('marks work after a prompt busy when both arrive in one payload', () => {
    markAgentOutput('agent-1', encode(codexPrompt + '\r\nRunning tests...'), 'task-1');

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it.each(['\x1b[H', '\x1b[1;1H', '\x1b[H\x1b[2J', '\x1b[?1049h'])(
    'ignores a working indicator from before a redraw (%j) in the same payload',
    (redraw) => {
      markAgentOutput(
        'agent-1',
        encode('Working (2s • esc to interrupt)\r\n' + redraw + 'Done\r\n› '),
        'task-1',
      );

      expect(getTaskDotStatus('task-1')).toBe('waiting');
    },
  );

  it('keeps a prompt idle when the Codex footer arrives in a separate payload', () => {
    markAgentOutput('agent-1', encode('› \r\n'), 'task-1');
    markAgentOutput('agent-1', encode('gpt-5.5 default · /repo/.worktrees/task'), 'task-1');

    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it.each([false, true])('keeps Codex working with a footer (split: %s)', (split) => {
    const working = 'Working (2s • esc to interrupt)\r\n› \r\n';
    const footer = 'gpt-5.5 default · /repo/.worktrees/task';
    for (const chunk of split ? [working, footer] : [working + footer]) {
      markAgentOutput('agent-1', encode(chunk), 'task-1');
    }

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it('does not extend activity when only a Codex footer redraw follows', () => {
    markAgentOutput('agent-1', encode('Working (2s • esc to interrupt)\r\n› \r\n'), 'task-1');
    vi.advanceTimersByTime(14_000);

    markAgentOutput('agent-1', encode('gpt-5.5 default · /repo/.worktrees/task'), 'task-1');
    expect(isAgentIdle('agent-1')).toBe(false);

    vi.advanceTimersByTime(1_000);
    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it('keeps completed work idle when a footer follows its returned prompt', () => {
    markAgentOutput('agent-1', encode('Working (2s • esc to interrupt)'), 'task-1');
    markAgentOutput('agent-1', encode('\r\nDone\r\n› \r\n'), 'task-1');
    expect(isAgentIdle('agent-1')).toBe(true);

    markAgentOutput('agent-1', encode('gpt-5.5 default · /repo/.worktrees/task'), 'task-1');
    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it('counts work following a footer in the same payload as activity', () => {
    markAgentOutput('agent-1', encode('› \r\n'), 'task-1');
    markAgentOutput(
      'agent-1',
      encode('gpt-5.5 default · /repo/.worktrees/task\r\nRunning tests...'),
      'task-1',
    );

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  describe('agent prompt above a footer', () => {
    // Claude's input box and Gemini's composer are not the last line, and
    // Gemini keeps its composer visible while working.
    const claudePrompt = [
      '────────────────────────────────',
      '❯ ',
      '────────────────────────────────',
      '⏵⏵ accept edits on (shift+tab to cycle)',
    ].join('\r\n');
    const geminiPrompt = 'workspace /repo branch main\r\n> Type your message or @path/to/file';

    it.each([
      ['Claude', claudePrompt],
      ['Gemini', geminiPrompt],
    ])('goes idle shortly after a quiet %s prompt', (_name, prompt) => {
      markAgentSpawned('agent-1');
      markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + prompt), 'task-1');
      expect(isAgentIdle('agent-1')).toBe(false);

      vi.advanceTimersByTime(2_000);
      expect(isAgentIdle('agent-1')).toBe(true);
    });

    it.each(READY_AGENT_FRAME_FIXTURES.map((f) => [f.name, f.frame]))(
      'goes idle shortly after the recorded frame: %s',
      (_name, frame) => {
        markAgentSpawned('agent-1');
        markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + frame), 'task-1');

        vi.advanceTimersByTime(2_000);
        expect(isAgentIdle('agent-1')).toBe(true);
      },
    );

    // Gemini and Copilot show a cancel hint beside a visible composer while working.
    it.each([
      ['Gemini', '⠋ Thinking… (esc to cancel, 5s)\r\n' + geminiPrompt],
      ['Copilot', '◎ Thinking (Esc to cancel)\r\n❯ \r\nMode: interactive | Claude Sonnet 4.5'],
    ])('keeps the long timeout while a %s cancel hint is visible', (_name, frame) => {
      markAgentSpawned('agent-1');
      markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + frame), 'task-1');

      vi.advanceTimersByTime(2_000);
      expect(isAgentIdle('agent-1')).toBe(false);

      vi.advanceTimersByTime(13_000);
      expect(isAgentIdle('agent-1')).toBe(true);
    });

    it('stays busy while spinner output keeps arriving with the prompt visible', () => {
      markAgentSpawned('agent-1');
      for (let i = 0; i < 10; i += 1) {
        markAgentOutput('agent-1', encode('\x1b[H\x1b[2J⠋ Thinking…\r\n' + geminiPrompt), 'task-1');
        vi.advanceTimersByTime(500);
      }

      expect(isAgentIdle('agent-1')).toBe(false);
    });

    it('returns an already-idle agent to idle quickly when its prompt redraws off the last line', () => {
      markAgentSpawned('agent-1');
      markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + claudePrompt), 'task-1');
      vi.advanceTimersByTime(2_000);
      expect(isAgentIdle('agent-1')).toBe(true);

      // A resize or tab switch reprints the same prompt (not on the last line).
      markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + claudePrompt), 'task-1');
      expect(isAgentIdle('agent-1')).toBe(false);

      vi.advanceTimersByTime(2_000);
      expect(isAgentIdle('agent-1')).toBe(true);
    });

    it('restores the long timeout when work follows a visible prompt', () => {
      markAgentSpawned('agent-1');
      markAgentOutput('agent-1', encode('\x1b[H\x1b[2J' + claudePrompt), 'task-1');
      // Inside the reset throttle window.
      vi.advanceTimersByTime(100);
      markAgentOutput('agent-1', encode('\r\nRunning tests...'), 'task-1');

      vi.advanceTimersByTime(5_000);
      expect(isAgentIdle('agent-1')).toBe(false);
    });
  });

  describe('shell terminals are not agent composers', () => {
    it.each([
      'user@host:~/repo$ ',
      'root@host:/repo# ',
      '[user@host repo]$ ',
      'PS C:\\repo> ',
      '\x1b[32muser@host\x1b[0m:~/repo$ \x1b[?2004h',
    ])('stops the task spinner when the shell returns to %s', (prompt) => {
      setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
      markAgentOutput('shell-1', encode('Running tests...\r\n'), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('shell_busy');

      markAgentOutput('shell-1', encode('Done\r\n' + prompt), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('idle');
    });

    it('does not let agent-like command output hide a returned shell prompt', () => {
      setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
      markAgentOutput('shell-1', encode('Working (1s)\r\nDone\r\nuser@host:~/repo$ '), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('idle');
    });

    // Claude run inside a shell draws `❯` while it works; only shell-only
    // prompts may override its working indicator.
    it('keeps an agent working inside a shell busy at its ❯ composer', () => {
      setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
      markAgentOutput('shell-1', encode('✳ Working… (3s · esc to interrupt)\r\n❯ '), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('shell_busy');
    });

    // `\bupdate\b.*\?` would read this prompt as a question.
    it('does not read a question-like shell prompt as needing input', () => {
      setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
      markAgentOutput('shell-1', encode('Done\r\nuser@host:~/update-tool (main?)$ '), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('idle');
    });

    it('recognizes a background standalone shell prompt split across chunks', () => {
      mockTerminals['term-1'] = { id: 'term-1', name: 'Terminal 1', agentId: 'shell-1' };
      markAgentOutput('shell-1', encode('Done\r\nuser@host:~/repo'), 'term-1');
      expect(isAgentIdle('shell-1')).toBe(false);
      markAgentOutput('shell-1', encode('$ '), 'term-1');
      expect(isAgentIdle('shell-1')).toBe(true);
    });

    it.each(['Progress: 100%', 'Cost: 10$', 'user@host:~/repo$ npm test\r\nRunning tests...'])(
      'keeps real output active: %s',
      (output) => {
        setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
        markAgentOutput('shell-1', encode(output), 'task-1');
        expect(getTaskAttentionState('task-1')).toBe('shell_busy');
      },
    );

    // A shell running Vim or a Starship-themed prompt can show an
    // AGENT_READY_TAIL_PATTERNS match (e.g. "-- INSERT --") on a line that
    // isn't the terminal's last line. That must not arm the 2s agent-prompt
    // confirmation timer meant for Claude/Gemini composers — a shell that
    // is genuinely busy (editing a file) should keep the normal 15s timeout.
    it('keeps a shell active for the full idle timeout when a prompt-like line is not the tail', () => {
      setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });

      markAgentOutput('shell-1', encode('-- INSERT --\r\nsome buffer text'), 'task-1');
      expect(getTaskAttentionState('task-1')).toBe('shell_busy');

      vi.advanceTimersByTime(2_000);
      expect(getTaskAttentionState('task-1')).toBe('shell_busy');

      vi.advanceTimersByTime(13_000);
      expect(getTaskAttentionState('task-1')).toBe('idle');
    });

    it('treats a standalone terminal as a shell too', () => {
      mockTerminals['term-1'] = { id: 'term-1', name: 'Terminal 1', agentId: 'shell-1' };

      markAgentOutput('shell-1', encode('-- INSERT --\r\nsome buffer text'), 'term-1');
      vi.advanceTimersByTime(2_000);
      expect(isAgentIdle('shell-1')).toBe(false);

      vi.advanceTimersByTime(13_000);
      expect(isAgentIdle('shell-1')).toBe(true);
    });
  });
});

describe('task attention state', () => {
  it('returns ready for committed clean tasks without active attention', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
    };

    expect(getTaskAttentionState('task-1')).toBe('ready');
    expect(getTaskDotStatus('task-1')).toBe('ready');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('keeps a busy terminal visible on a ready or review task without ranking it higher', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
    };
    expect(isTaskTerminalBusy('task-1')).toBe(false);

    markAgentSpawned('shell-1');
    expect(getTaskAttentionState('task-1')).toBe('ready');
    expect(isTaskTerminalBusy('task-1')).toBe(true);

    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'], needsReview: true });
    expect(getTaskAttentionState('task-1')).toBe('review');
    expect(isTaskTerminalBusy('task-1')).toBe(true);
  });

  it('leaves a working agent in charge of the activity when a shell is also busy', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], shellAgentIds: ['shell-1'] });
    setMockAgent('agent-1', { status: 'running' });
    markAgentSpawned('agent-1');
    markAgentSpawned('shell-1');
    expect(getTaskAttentionState('task-1')).toBe('active');
    expect(isTaskTerminalBusy('task-1')).toBe(false);
  });

  it.each([
    { overall: 'failure', failing: 1 },
    { overall: 'failure', failing: 0 },
    { overall: 'pending', failing: 1 },
  ])('does not report ready for a CI failure ($overall, $failing failing)', (prChecks) => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
    };
    mockPrChecks['task-1'] = prChecks;

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
  });

  it('does not report ready from a stale git status snapshot', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now() - 6 * 60_000,
    };

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('does not report ready from a failed git status refresh', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
      error: 'worktree missing',
    };

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('does not report ready while a git status refresh is pending', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
      refreshing: true,
    };

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('does not report ready after a git status snapshot has been marked stale', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
      stale: true,
    };

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('returns active when a running task agent is currently producing output', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });

    markAgentSpawned('agent-1');

    expect(getTaskAttentionState('task-1')).toBe('active');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('returns shell_busy without demanding attention when only a task shell is producing output', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });

    markAgentSpawned('shell-1');

    expect(getTaskAttentionState('task-1')).toBe('shell_busy');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('names the terminal when only a task shell is asking', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], shellAgentIds: ['shell-1'] });
    setMockAgent('agent-1', { status: 'running' });
    markAgentSpawned('agent-1');
    // oh-my-zsh's default update mode stops a new shell at this prompt.
    markAgentOutput(
      'shell-1',
      new TextEncoder().encode('[oh-my-zsh] Would you like to update? [Y/n] '),
      'task-1',
    );
    vi.advanceTimersByTime(1_000);

    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(isTaskTerminalAsking('task-1')).toBe(true);

    markAgentOutput(
      'agent-1',
      new TextEncoder().encode('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No'),
      'task-1',
    );
    vi.advanceTimersByTime(1_000);
    expect(isTaskTerminalAsking('task-1')).toBe(false);
  });

  it('does not keep asking once a shell command has finished', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
    // A finished command left a question in the output; the shell is back at a
    // prompt the agent-prompt patterns do not know.
    const output = 'Do you want to continue? [Y/n] y\r\nUpdated 3 packages\r\nλ ';
    markAgentOutput('shell-1', new TextEncoder().encode(output), 'task-1');
    vi.advanceTimersByTime(1_000);

    expect(getTaskAttentionState('task-1')).not.toBe('needs_input');
  });

  it('clears an answered shell question once the prompt sets the cursor shape', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
    // zsh draws its prompt, then switches to a bar cursor (`ESC [ 5 SP q`).
    const output = 'Proceed? [y/N] y\r\nDone\r\n~/x on main\r\n❯ \x1b[5 q';
    markAgentOutput('shell-1', new TextEncoder().encode(output), 'task-1');
    vi.advanceTimersByTime(1_000);

    expect(getTaskAttentionState('task-1')).not.toBe('needs_input');
  });

  it('still reports ready while a task shell keeps producing output', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    mockTaskGitStatus['task-1'] = {
      has_committed_changes: true,
      has_uncommitted_changes: false,
      current_branch: 'task/example',
      refreshedAt: Date.now(),
    };

    markAgentSpawned('shell-1');

    expect(getTaskAttentionState('task-1')).toBe('ready');
    expect(getTaskDotStatus('task-1')).toBe('ready');
  });

  it('keeps reporting active when an agent works alongside a busy shell', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], shellAgentIds: ['shell-1'] });
    setMockAgent('agent-1', { status: 'running' });

    markAgentSpawned('agent-1');
    markAgentSpawned('shell-1');

    expect(getTaskAttentionState('task-1')).toBe('active');
    expect(getTaskDotStatus('task-1')).toBe('busy');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('returns error when a task agent exits non-zero', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'exited', exitCode: 1, signal: null });

    expect(getTaskAttentionState('task-1')).toBe('error');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('does not report the agents killed by closing a task as an error', () => {
    setMockAgent('agent-1', { status: 'exited', exitCode: null, signal: 'SIGHUP' });
    for (const closingStatus of ['closing', 'removing'] as const) {
      setMockTask('task-1', { agentIds: ['agent-1'], closingStatus });
      expect(getTaskAttentionState('task-1')).toBe('idle');
    }
    // A close that failed, or no close at all, still shows the dead agent.
    for (const closingStatus of ['error', undefined] as const) {
      setMockTask('task-1', { agentIds: ['agent-1'], closingStatus });
      expect(getTaskAttentionState('task-1')).toBe('error');
    }
  });

  it('marks coordinator review tasks as review attention', () => {
    setMockTask('task-1', { needsReview: true });

    expect(getTaskAttentionState('task-1')).toBe('review');
    expect(getTaskDotStatus('task-1')).toBe('review');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('detects question state for background task agents', () => {
    mockActiveTaskId = 'task-1';
    setMockTask('task-2', { agentIds: ['agent-2'] });
    setMockAgent('agent-2', { status: 'running' });

    const question = new TextEncoder().encode('Continue? [Y/n]');
    markAgentOutput('agent-2', question, 'task-2');

    expect(isAgentAskingQuestion('agent-2')).toBe(true);
    expect(getTaskAttentionState('task-2')).toBe('needs_input');
    expect(taskNeedsAttention('task-2')).toBe(true);
  });

  it('detects question state for task shell terminals', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });

    const question = new TextEncoder().encode('Continue? [Y/n]');
    markAgentOutput('shell-1', question, 'task-1');

    expect(isAgentAskingQuestion('shell-1')).toBe(true);
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('clears task shell question state when the shell prompt returns', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });

    markAgentOutput('shell-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('needs_input');

    markAgentOutput('shell-1', new TextEncoder().encode('\n$ '), 'task-1');

    expect(isAgentAskingQuestion('shell-1')).toBe(false);
    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(taskNeedsAttention('task-1')).toBe(false);
  });

  it('preserves question state for throttled background prompt transitions', () => {
    mockActiveTaskId = 'task-1';
    setMockTask('task-2', { agentIds: ['agent-2'] });
    setMockAgent('agent-2', { status: 'running' });

    markAgentOutput('agent-2', new TextEncoder().encode('Building project...'), 'task-2');
    expect(getTaskAttentionState('task-2')).toBe('active');

    vi.advanceTimersByTime(300);
    markAgentOutput('agent-2', new TextEncoder().encode('Continue? [Y/n]'), 'task-2');

    expect(isAgentAskingQuestion('agent-2')).toBe(true);
    expect(getTaskAttentionState('task-2')).toBe('needs_input');
    expect(taskNeedsAttention('task-2')).toBe(true);
  });

  it('returns review for tasks with needsReview flag set', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], needsReview: true });
    setMockAgent('agent-1', { status: 'running' });

    expect(getTaskAttentionState('task-1')).toBe('review');
    expect(taskNeedsAttention('task-1')).toBe(true);
  });

  it('clears question state once the agent redraws its main prompt (idle self-heal)', () => {
    mockActiveTaskId = 'task-1';
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });

    // Agent asks conversationally — question detected, prompt box would disable.
    markAgentOutput(
      'agent-1',
      new TextEncoder().encode('Would you like me to continue?'),
      'task-1',
    );
    expect(isAgentAskingQuestion('agent-1')).toBe(true);

    // Agent redraws its bare ❯ prompt (the question text still lingers in the
    // 16KB tail buffer).  The trailing analysis must un-latch the flag rather
    // than leaving it stuck true once the agent goes idle.
    vi.advanceTimersByTime(300);
    markAgentOutput('agent-1', new TextEncoder().encode('\r❯\ropus · /x · ctx:1k/200k'), 'task-1');

    expect(isAgentAskingQuestion('agent-1')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// open questions (independent of the prioritized attention state)
// ---------------------------------------------------------------------------
describe('getTaskOpenQuestion', () => {
  it('returns null when nothing in the task is asking', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });

    expect(getTaskOpenQuestion('task-1')).toBeNull();
  });

  it('reports the question even when another agent in the task exited non-zero', () => {
    setMockTask('task-1', { agentIds: ['agent-1', 'agent-2'] });
    setMockAgent('agent-1', { status: 'exited', exitCode: 1, signal: null });
    setMockAgent('agent-2', { status: 'running' });

    markAgentOutput('agent-2', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    // The prioritized display status hides the question behind the failure...
    expect(getTaskAttentionState('task-1')).toBe('error');
    // ...but a human answer is still owed, so callers must be able to see it.
    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-2');
  });

  it('reports the question even when the task is flagged for review', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], needsReview: true });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    expect(getTaskAttentionState('task-1')).toBe('review');
    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-1');
  });

  it('returns the newest question when several agents are asking', () => {
    setMockTask('task-1', { agentIds: ['agent-1', 'agent-2'] });
    setMockAgent('agent-1', { status: 'running' });
    setMockAgent('agent-2', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');
    const first = expectDefined(getTaskOpenQuestion('task-1')).since;
    vi.advanceTimersByTime(5_000);
    markAgentOutput('agent-2', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    const newest = expectDefined(getTaskOpenQuestion('task-1'));
    expect(newest.agentId).toBe('agent-2');
    expect(newest.since).toBe(first + 5_000);
    expect(getTaskOpenQuestions('task-1')).toEqual([newest, { agentId: 'agent-1', since: first }]);
  });

  it('reports a question coming from a task shell', () => {
    setMockTask('task-1', { agentIds: [], shellAgentIds: ['shell-1'] });

    markAgentOutput('shell-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('shell-1');
  });

  it('ignores a question left behind by an agent that is no longer running', () => {
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');
    expect(getTaskOpenQuestion('task-1')).not.toBeNull();

    setMockAgent('agent-1', { status: 'exited', exitCode: 0, signal: null });

    expect(getTaskOpenQuestion('task-1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// task dot status
// ---------------------------------------------------------------------------
describe('getTaskDotStatus', () => {
  it('returns review for tasks with needsReview flag set', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], needsReview: true });
    setMockAgent('agent-1', { status: 'running' });

    expect(getTaskDotStatus('task-1')).toBe('review');
  });

  it('returns busy over review when an agent is actively producing output', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], needsReview: true });
    setMockAgent('agent-1', { status: 'running' });
    markAgentSpawned('agent-1');

    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it('keeps a chat busy while background sub-agents or commands outlive its turn', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], mainAgentView: 'chat', needsReview: true });
    const chatState = { status: 'ready', items: [], requests: [], backgroundTasks: 1 };
    setMockAgent('agent-1', { taskId: 'task-1', def: { id: 'claude-code' }, chatState });

    expect(getTaskDotStatus('task-1')).toBe('busy');
    // Snooze, babysit and the canvas read idleness, so they wait for the work too.
    expect(isAgentIdle('agent-1')).toBe(false);

    setMockAgent('agent-1', {
      taskId: 'task-1',
      def: { id: 'claude-code' },
      chatState: { ...chatState, backgroundTasks: undefined },
    });
    expect(getTaskDotStatus('task-1')).toBe('review');
    expect(isAgentIdle('agent-1')).toBe(true);
  });
});

describe('coordinator auto-trust', () => {
  it('auto-accepts trust dialogs for skip-permission coordinator subtasks even when global auto-trust is off', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: true,
      controlledBy: 'human',
    });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode(CLAUDE_TRUST_DIALOG), 'task-1');

    expect(isAutoTrustSettling('agent-1')).toBe(true);
    expect(getTaskAttentionState('task-1')).not.toBe('needs_input');
  });

  it('clears false human-control holds after forced auto-trust accepts a coordinator subtask dialog', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: true,
      controlledBy: 'human',
      userActivityHoldUntil: Date.now() + 5_000,
    });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode(CLAUDE_TRUST_DIALOG), 'task-1');
    vi.advanceTimersByTime(50);

    expect(setStore).toHaveBeenCalledWith('tasks', 'task-1', 'userActivityHoldUntil', undefined);
    expect(setStore).toHaveBeenCalledWith('tasks', 'task-1', 'controlledBy', 'coordinator');
    expect(invoke).toHaveBeenCalledWith('mcp_control_changed', {
      taskId: 'task-1',
      controlledBy: 'coordinator',
    });
  });

  it('clears false human-control holds after global auto-trust accepts a coordinator subtask dialog', () => {
    mockAutoTrustFolders = true;
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: false,
      controlledBy: 'human',
      userActivityHoldUntil: Date.now() + 5_000,
    });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode(CLAUDE_TRUST_DIALOG), 'task-1');
    vi.advanceTimersByTime(50);

    expect(setStore).toHaveBeenCalledWith('tasks', 'task-1', 'userActivityHoldUntil', undefined);
    expect(setStore).toHaveBeenCalledWith('tasks', 'task-1', 'controlledBy', 'coordinator');
    expect(invoke).toHaveBeenCalledWith('mcp_control_changed', {
      taskId: 'task-1',
      controlledBy: 'coordinator',
    });
  });

  it('does not clear a real prompt draft while accepting a trust dialog', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: true,
      controlledBy: 'human',
      promptDraftActive: true,
      userActivityHoldUntil: Date.now() + 5_000,
    });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode(CLAUDE_TRUST_DIALOG), 'task-1');
    vi.advanceTimersByTime(50);

    expect(enterWasSent()).toBe(true);
    expect(setStore).not.toHaveBeenCalledWith('tasks', 'task-1', 'controlledBy', 'coordinator');
    expect(invoke).not.toHaveBeenCalledWith('mcp_control_changed', {
      taskId: 'task-1',
      controlledBy: 'coordinator',
    });
  });

  it('does not clear pending terminal input while accepting a trust dialog', () => {
    setMockTask('task-1', {
      agentIds: ['agent-1'],
      coordinatedBy: 'coord-1',
      skipPermissions: true,
      controlledBy: 'human',
      terminalInputPending: true,
      userActivityHoldUntil: Date.now() + 5_000,
    });
    setMockAgent('agent-1', { status: 'running' });

    markAgentOutput('agent-1', new TextEncoder().encode(CLAUDE_TRUST_DIALOG), 'task-1');
    vi.advanceTimersByTime(50);

    expect(enterWasSent()).toBe(true);
    expect(setStore).not.toHaveBeenCalledWith('tasks', 'task-1', 'controlledBy', 'coordinator');
    expect(invoke).not.toHaveBeenCalledWith('mcp_control_changed', {
      taskId: 'task-1',
      controlledBy: 'coordinator',
    });
  });
});

// ---------------------------------------------------------------------------
// Hook-reported status (authoritative over PTY heuristics when present)
// ---------------------------------------------------------------------------

describe('hook-reported agent status', () => {
  function hook(
    agentId: string,
    state: 'working' | 'waiting' | 'done',
    event = 'UserPromptSubmit',
  ): void {
    applyAgentHookEvent({ agentId, taskId: 'task-1', state, event, at: Date.now() });
  }

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running' });
  });

  it('reports needs_input from a waiting hook with the hook onset as since', () => {
    vi.setSystemTime(new Date('2026-05-10T10:05:00Z'));
    hook('agent-1', 'waiting', 'PermissionRequest');

    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
    expect(getTaskOpenQuestion('task-1')).toEqual({
      agentId: 'agent-1',
      since: new Date('2026-05-10T10:05:00Z').getTime(),
    });
  });

  it('reports active from a working hook even when the terminal is silent', () => {
    hook('agent-1', 'working');
    vi.advanceTimersByTime(60_000);

    expect(getTaskAttentionState('task-1')).toBe('active');
    expect(getTaskDotStatus('task-1')).toBe('busy');
  });

  it('lets a working hook veto a question the heuristics see on screen', () => {
    hook('agent-1', 'working', 'PreToolUse');
    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    expect(isAgentAskingQuestion('agent-1')).toBe(true);
    expect(getTaskAttentionState('task-1')).toBe('active');
    expect(getTaskOpenQuestion('task-1')).toBeNull();
  });

  it('lets hook state decide whether the agent is idle', () => {
    hook('agent-1', 'working');
    markAgentOutput('agent-1', new TextEncoder().encode('\r\n❯\r\nfooter'), 'task-1');
    vi.advanceTimersByTime(2_000);
    expect(isAgentIdle('agent-1')).toBe(false);

    markAgentOutput('agent-1', new TextEncoder().encode('Building project...'), 'task-1');
    hook('agent-1', 'done', 'Stop');
    expect(isAgentIdle('agent-1')).toBe(true);
  });

  it('drops to idle on Stop while the prompt is still being redrawn', () => {
    markAgentOutput('agent-1', new TextEncoder().encode('Building project...'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('active');

    hook('agent-1', 'done', 'Stop');
    markAgentOutput('agent-1', new TextEncoder().encode('> '), 'task-1');

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
  });

  it('still trusts the heuristics for prompts that fire no hook once the turn is over', () => {
    hook('agent-1', 'done', 'Stop');
    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');

    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-1');
  });

  it('does not revive an old terminal question when a subtask finishes off screen', () => {
    setMockTask('task-1', { agentIds: ['agent-1'], coordinatedBy: 'parent' });
    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    forgetAgentOutput('agent-1');

    vi.advanceTimersByTime(1);
    hook('agent-1', 'working');
    expect(getTaskAttentionState('task-1')).toBe('active');
    vi.advanceTimersByTime(1);
    hook('agent-1', 'done', 'Stop');

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskOpenQuestions('task-1')).toEqual([]);
    expect(getTaskActivityTooltip('task-1')).toContain('Turn finished');

    // Cursor/focus housekeeping does not make the old dialog current again.
    vi.advanceTimersByTime(1_200);
    markAgentOutput('agent-1', new TextEncoder().encode('\x1b[?25h'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskOpenQuestions('task-1')).toEqual([]);

    // Fresh terminal evidence may still report a new, hookless question.
    vi.advanceTimersByTime(1_200);
    markAgentOutput('agent-1', new TextEncoder().encode('Continue? [Y/n]'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-1');
  });

  it('lets Stop win over an answered dialog that only lingers on screen', () => {
    // Codex repaints only changed rows, so later output never redraws the dialog.
    markAgentOutput('agent-1', new TextEncoder().encode('Allow this command?\r\n'), 'task-1');
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    vi.advanceTimersByTime(1_200);
    markAgentOutput('agent-1', new TextEncoder().encode('Working (1s)'), 'task-1');
    vi.advanceTimersByTime(1_200);
    hook('agent-1', 'done', 'Stop');
    markAgentOutput('agent-1', new TextEncoder().encode(' Ran touch'), 'task-1');
    vi.advanceTimersByTime(1_200);

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskOpenQuestions('task-1')).toEqual([]);

    // Drawing the question again makes it current.
    markAgentOutput('agent-1', new TextEncoder().encode('\r\nAllow this command?'), 'task-1');
    vi.advanceTimersByTime(1_200);
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
  });

  it('does not refresh an old question when delayed analysis runs after Stop', () => {
    markAgentOutput('agent-1', new TextEncoder().encode('Starting...'), 'task-1');
    vi.advanceTimersByTime(1);
    markAgentOutput('agent-1', new TextEncoder().encode('\nContinue? [Y/n]'), 'task-1');
    vi.advanceTimersByTime(1);
    hook('agent-1', 'done', 'Stop');
    vi.advanceTimersByTime(1_200);

    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskOpenQuestions('task-1')).toEqual([]);
  });

  it('reports a failed turn as an error until the next turn starts', () => {
    hook('agent-1', 'working');
    hook('agent-1', 'done', 'StopFailure');
    expect(getTaskAttentionState('task-1')).toBe('error');
    expect(taskNeedsAttention('task-1')).toBe(true);

    // Claude's idle reminder must not quietly clear the failure.
    vi.advanceTimersByTime(60_000);
    hook('agent-1', 'done', 'Notification');
    expect(getTaskAttentionState('task-1')).toBe('error');

    hook('agent-1', 'working');
    expect(getTaskAttentionState('task-1')).toBe('active');
  });

  it('does not report an error for a turn that finished normally', () => {
    hook('agent-1', 'done', 'Stop');
    expect(getTaskAttentionState('task-1')).toBe('idle');
  });

  it('keeps needs_input for a prompt left unanswered past the stale window', () => {
    hook('agent-1', 'waiting', 'PermissionRequest');
    vi.advanceTimersByTime(AGENT_HOOK_STALE_MS * 2);
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
    expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-1');
  });

  it('preserves hook state on reattachment and clears it on an actual new launch or teardown', () => {
    hook('agent-1', 'waiting', 'PermissionRequest');
    markAgentSpawned('agent-1');
    expect(getAgentHookStatus('agent-1')?.state).toBe('waiting');
    applyAgentActivityObservation({
      kind: 'launch',
      agentId: 'agent-1',
      taskId: 'task-1',
      launchId: 'new-launch',
      sequence: 1,
      at: Date.now(),
    });
    expect(getAgentHookStatus('agent-1')).toBeNull();
    expect(getTaskAttentionState('task-1')).toBe('active');

    hook('agent-1', 'working');
    clearAgentActivity('agent-1');
    expect(getAgentHookStatus('agent-1')).toBeNull();
  });

  it('names the asking secondary agent rather than claiming primary activity', () => {
    setMockTask('task-1', { agentIds: ['agent-1', 'agent-2'] });
    setMockAgent('agent-2', { status: 'running' });
    hook('agent-1', 'working');
    hook('agent-2', 'waiting', 'PermissionRequest');
    expect(getTaskActivityTooltip('task-1')).toContain('Agent agent-2');
    expect(getTaskActivityTooltip('task-1')).toContain('hook report (PermissionRequest)');
  });

  it('labels hookless output inference and keeps unknown source times unknown', () => {
    markAgentSpawned('agent-1');
    expect(getTaskActivityTooltip('task-1')).toContain('Activity unknown');
    expect(getTaskActivityTooltip('task-1')).toContain('observation time unknown');
    markAgentOutput('agent-1', new TextEncoder().encode('Building project...'), 'task-1');
    expect(getTaskActivityTooltip('task-1')).toContain('Activity inferred from terminal output');
    expect(getTaskActivityTooltip('task-1')).toContain('observed');
    markAgentSpawned('agent-1');
    expect(getTaskActivityTooltip('task-1')).toContain('observation time unknown');
  });

  it('refreshes the observed output time at most once per second', () => {
    const observedAt = (iso: string) => `observed ${new Date(iso).toLocaleString()}`;
    markAgentSpawned('agent-1');
    vi.setSystemTime(new Date('2026-05-10T10:00:00.500Z'));
    markAgentOutput('agent-1', new TextEncoder().encode('Building 1'), 'task-1');

    vi.setSystemTime(new Date('2026-05-10T10:00:01.200Z'));
    markAgentOutput('agent-1', new TextEncoder().encode('Building 2'), 'task-1');
    expect(getTaskActivityTooltip('task-1')).toContain(observedAt('2026-05-10T10:00:00Z'));

    vi.setSystemTime(new Date('2026-05-10T10:00:01.600Z'));
    markAgentOutput('agent-1', new TextEncoder().encode('Building 3'), 'task-1');
    expect(getTaskActivityTooltip('task-1')).toContain(observedAt('2026-05-10T10:00:01Z'));
  });

  // A lost `Stop` leaves the hook at `working`. Recorded Claude Code 2.1 repaints
  // about every 0.1 s mid-turn (0.34 s at most) with its input box on screen,
  // and goes silent at that prompt once the turn ends.
  describe('stalled Claude turn', () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const inputBox = [
      '────────────────────────────────',
      '❯ ',
      '────────────────────────────────',
      '⏵⏵ accept edits on (shift+tab to cycle)',
    ].join('\r\n');
    const workingFrame = (seconds: number) =>
      `\x1b[H\x1b[2J✻ Running… (${seconds}s · esc to interrupt)\r\n${inputBox}`;
    const doneFrame = `\x1b[H\x1b[2J✻ Worked for 7s\r\n${inputBox}`;
    const permissionDialog = [
      '\x1b[H\x1b[2J Bash command',
      '   npm test',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No, and tell Claude what to do differently (esc)',
    ].join('\r\n');

    function claudeWorks(durationMs: number, gapMs = 100): void {
      for (let elapsed = gapMs; elapsed <= durationMs; elapsed += gapMs) {
        vi.advanceTimersByTime(gapMs);
        markAgentOutput('agent-1', encode(workingFrame(Math.floor(elapsed / 1000))), 'task-1');
      }
    }

    function finishTurnWithoutStop(): void {
      hook('agent-1', 'working');
      claudeWorks(7_000);
      markAgentOutput('agent-1', encode(doneFrame), 'task-1');
    }

    beforeEach(() => {
      setMockAgent('agent-1', { status: 'running', def: { command: 'claude' } });
    });

    it('stops reporting working once Claude sits silent at its prompt', () => {
      finishTurnWithoutStop();
      expect(getTaskAttentionState('task-1')).toBe('active');

      vi.advanceTimersByTime(2_000);

      expect(getAgentHookStatus('agent-1')?.state).toBe('working');
      expect(isAgentIdle('agent-1')).toBe(true);
      expect(getTaskAttentionState('task-1')).toBe('idle');
      expect(getTaskDotStatus('task-1')).toBe('waiting');
      expect(getTaskActivityTooltip('task-1')).toContain('No ongoing activity detected');
    });

    it('lets the canvases take a request once the stalled turn has gone quiet', () => {
      setMockAgent('agent-1', { status: 'running', def: { command: 'claude' }, canvasTools: true });
      const blocker = () => activationBlocker(canvasActivationInput({}, 'agent-1'));
      finishTurnWithoutStop();
      expect(blocker()).toBe('The agent is still working.');

      vi.advanceTimersByTime(2_000);

      expect(blocker()).toBe('');
    });

    it('drops the tool line from the board card once the stalled turn has gone quiet', () => {
      const card = () => activityLine(mockTasks['task-1'] as Task).text;
      applyAgentHookEvent({
        agentId: 'agent-1',
        taskId: 'task-1',
        state: 'working',
        event: 'PreToolUse',
        toolName: 'Bash',
        detail: 'npm test',
        at: Date.now(),
      });
      claudeWorks(7_000);
      markAgentOutput('agent-1', encode(doneFrame), 'task-1');
      expect(card()).toBe('Bash · npm test');

      vi.advanceTimersByTime(2_000);

      expect(card()).not.toContain('Bash');
    });

    it('reports working again as soon as Claude repaints', () => {
      finishTurnWithoutStop();
      vi.advanceTimersByTime(2_000);

      claudeWorks(100);

      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it.each(['Running tests…', 'Printing a shell marker: $'])(
      'keeps a quiet tool working after %j',
      (line) => {
        hook('agent-1', 'working', 'PreToolUse');
        vi.advanceTimersByTime(1_000);
        markAgentOutput('agent-1', encode(line), 'task-1');
        vi.advanceTimersByTime(15_000);
        expect(getTaskAttentionState('task-1')).toBe('active');
      },
    );

    it('restores Working when a tool reports progress after a quiet prompt', () => {
      finishTurnWithoutStop();
      vi.advanceTimersByTime(2_000);
      expect(getTaskAttentionState('task-1')).toBe('idle');
      hook('agent-1', 'working', 'PostToolUse');
      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('keeps reporting working while Claude repaints with its prompt visible', () => {
      hook('agent-1', 'working');
      claudeWorks(10_000, 340);

      expect(isAgentIdle('agent-1')).toBe(false);
      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('keeps reporting working while background work runs behind the idle prompt', () => {
      finishTurnWithoutStop();
      applyAgentHookEvent({
        agentId: 'agent-1',
        taskId: 'task-1',
        state: 'working',
        event: 'SubagentRunning',
        background: true,
        at: Date.now(),
      });

      vi.advanceTimersByTime(60_000);

      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('keeps reporting working when the only output predates the turn', () => {
      markAgentOutput('agent-1', encode(doneFrame), 'task-1');
      vi.advanceTimersByTime(5_000);
      hook('agent-1', 'working');

      vi.advanceTimersByTime(60_000);

      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('keeps reporting working after reattaching before any output arrives', () => {
      hook('agent-1', 'working');
      markAgentSpawned('agent-1');

      vi.advanceTimersByTime(20_000);

      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('keeps reporting working after its terminal unmounts mid-turn', () => {
      hook('agent-1', 'working');
      claudeWorks(3_000);
      forgetAgentOutput('agent-1');

      vi.advanceTimersByTime(20_000);

      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('leaves a non-Claude agent to its hook', () => {
      setMockAgent('agent-1', { status: 'running', def: { command: 'codex' } });
      finishTurnWithoutStop();

      vi.advanceTimersByTime(2_000);

      expect(isAgentIdle('agent-1')).toBe(false);
      expect(getTaskAttentionState('task-1')).toBe('active');
    });

    it('shows a dialog left on screen once the stalled turn has gone quiet', () => {
      hook('agent-1', 'working');
      claudeWorks(1_000);
      markAgentOutput('agent-1', encode(permissionDialog), 'task-1');

      vi.advanceTimersByTime(15_000);

      expect(getTaskAttentionState('task-1')).toBe('needs_input');
      expect(getTaskOpenQuestion('task-1')?.agentId).toBe('agent-1');
      expect(getTaskActivityTooltip('task-1')).toContain('Waiting for input');
    });
  });
});

// ---------------------------------------------------------------------------
// Keep-warm pings
// ---------------------------------------------------------------------------

describe('keep-warm ping turns', () => {
  function hook(state: 'working' | 'waiting' | 'done', event = 'UserPromptSubmit'): void {
    applyAgentHookEvent({ agentId: 'agent-1', taskId: 'task-1', state, event, at: Date.now() });
  }

  /** What `sendPrompt` does for a keep-warm ping, plus the turn's hooks. */
  function ping(end: 'Stop' | 'StopFailure' = 'Stop'): void {
    beginKeepWarmPing('agent-1', 'task-1');
    markAgentBusy('agent-1');
    vi.advanceTimersByTime(500);
    hook('working');
    vi.advanceTimersByTime(2_000);
    hook('done', end);
  }

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
    setMockTask('task-1', { agentIds: ['agent-1'] });
    setMockAgent('agent-1', { status: 'running', def: { command: 'claude' } });
    // The user is looking at another task.
    mockActiveTaskId = 'task-2';
    hook('working');
    hook('done', 'Stop');
    vi.advanceTimersByTime(55 * 60_000);
  });

  afterEach(() => resetKeepWarmPings());

  it('leaves the task idle while its agent answers the ping', () => {
    beginKeepWarmPing('agent-1', 'task-1');
    markAgentBusy('agent-1');
    hook('working');

    expect(isAgentIdle('agent-1')).toBe(false);
    expect(isTaskWorking('task-1')).toBe(false);
    expect(getTaskAttentionState('task-1')).toBe('idle');
    expect(getTaskDotStatus('task-1')).toBe('waiting');
  });

  it('neither marks the task unread nor reads an unread turn', () => {
    expect(isTaskUnread('task-1')).toBe(true);
    ping();
    expect(isTaskUnread('task-1')).toBe(true);

    markTaskRead('task-1');
    vi.advanceTimersByTime(55 * 60_000);
    ping();
    expect(isTaskUnread('task-1')).toBe(false);
  });

  it("keeps the agent's last real reply, not the ping's ok", () => {
    applyAgentHookEvent({
      agentId: 'agent-1',
      taskId: 'task-1',
      state: 'done',
      event: 'Stop',
      lastAssistantMessage: 'Fixed the flaky test.',
      at: Date.now(),
    });
    beginKeepWarmPing('agent-1', 'task-1');
    markAgentBusy('agent-1');
    hook('working');
    expect(getAgentHookStatus('agent-1')?.lastAssistantMessage).toBe('Fixed the flaky test.');
    applyAgentHookEvent({
      agentId: 'agent-1',
      taskId: 'task-1',
      state: 'done',
      event: 'Stop',
      lastAssistantMessage: 'ok',
      at: Date.now(),
    });
    expect(getAgentHookStatus('agent-1')?.lastAssistantMessage).toBe('Fixed the flaky test.');
  });

  it('keeps a failed ping out of the task status', () => {
    ping('StopFailure');
    endKeepWarmPing('agent-1');
    expect(getTaskAttentionState('task-1')).toBe('idle');
  });

  it('says when the conversation was last kept warm, once the ping is over', () => {
    beginKeepWarmPing('agent-1', 'task-1');
    expect(getTaskActivityTooltip('task-1')).not.toContain('kept warm');
    endKeepWarmPing('agent-1');
    expect(getTaskActivityTooltip('task-1')).toContain('Prompt cache kept warm');
  });

  it('shows the next real turn as usual', () => {
    ping();
    endKeepWarmPing('agent-1');
    // A prompt or typing forgets the ping (sendPrompt, the terminal's onData).
    forgetKeepWarmPing('agent-1');
    vi.advanceTimersByTime(60_000);
    hook('working');
    expect(getTaskAttentionState('task-1')).toBe('active');
    hook('done', 'Stop');
    expect(isTaskUnread('task-1')).toBe(true);
  });

  it('still shows a question the ping raises', () => {
    beginKeepWarmPing('agent-1', 'task-1');
    markAgentBusy('agent-1');
    hook('waiting', 'PermissionRequest');
    expect(getTaskAttentionState('task-1')).toBe('needs_input');
  });
});
