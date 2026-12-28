import {
  createSignal,
  createEffect,
  createMemo,
  on,
  Show,
  onMount,
  onCleanup,
  untrack,
  batch,
} from 'solid-js';
import { fireAndForget, invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import {
  store,
  sendPrompt,
  setInitialPrompt,
  clearInitialPrompt,
  registerFocusFn,
  unregisterFocusFn,
  registerAction,
  unregisterAction,
  getAgentOutputTail,
  stripAnsi,
  onAgentReady,
  offAgentReady,
  normalizeCurrentFrame,
  looksLikeQuestion,
  isAgentTrustQuestionAutoHandled,
  isAutoTrustSettling,
  isAgentBlockedOnInput,
  isAgentIdle,
  setTaskLastInputAt,
  isPanelFocused,
  setTaskControl,
  markTaskUserActivity,
  setTaskPromptDraft,
  setTaskPromptDraftActive,
  setTaskFocusedPanel,
  setTaskTerminalInputPending,
  showNotification,
  concealTaskPromptInput,
} from '../store/store';
import {
  AgentInputBusyError,
  AgentInputWaitingError,
  AgentPromptPastedError,
  clearStagedNotification,
  holdInterruptedPromptPaste,
  setStagedNotificationUserEdited,
  setTaskTerminalInputPendingFromQuestion,
  settleChildUpdate,
} from '../store/tasks';
import { taskUsesAgentChat } from '../store/agent-chat';
import { rememberFromPrompt } from '../store/memory';
import { isLandedTaskState } from '../store/landing';
import { processAutoFireTick } from './autofire-tick';
import { ArrowUpIcon } from './icons';
import {
  resolveAutoSendVerifyOutcome,
  shouldAckInitialPromptDelivery,
  shouldHandoffCoordinatorQuestion,
  shouldRendererAutoSendInitialPrompt,
} from './prompt-control';
import {
  isMenuBlockingAutoSend,
  isScreenBlockingAutoSend,
  isStartupBlockingAutoSend,
  shouldAbortInitialPromptAfterTimeout,
} from './prompt-autosend-readiness';
import { hasUserPromptDraftText } from './prompt-draft';
import { pollUntilPromptAppearsInOutput } from './prompt-verify';
import { isAgentSuspended } from '../store/agent-suspend';
import type { SentChildUpdate, StagedNotification } from '../store/types';
import { debug, errMessage, warn as logWarn } from '../lib/log';
import { NOTIFICATION_ERROR_MS } from '../store/notification';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { taskAgentOpensSessionPicker } from '../lib/agent-args';

export interface PromptInputHandle {
  getText: () => string;
  setText: (value: string) => void;
}

interface PromptInputProps {
  taskId: string;
  taskName: string;
  agentId: string;
  coordinatedBy?: string;
  autoSendChildUpdates?: boolean;
  controlledBy?: 'human' | 'coordinator';
  stagedNotification?: StagedNotification;
  nowMs?: () => number;
  initialPrompt?: string;
  prefillPrompt?: string;
  onPrefillConsumed?: () => void;
  onSend?: (text: string) => void;
  ref?: (el: HTMLTextAreaElement) => void;
  handle?: (h: PromptInputHandle) => void;
}

// Quiescence: how often to snapshot and how long output must be stable.
const QUIESCENCE_POLL_MS = 500;
const QUIESCENCE_THRESHOLD_MS = 1_500;
// Never auto-send before this (agent still booting).
const AUTOSEND_MIN_WAIT_MS = 500;
// After detecting the agent's prompt (❯/›), wait this long and re-verify
// it's still visible before sending.  Catches transient prompt renders
// during initialization (e.g. Claude Code renders ❯ before fully loading).
const PROMPT_RECHECK_DELAY_MS = 1_500;
// How many consecutive stability checks must pass before auto-sending.
// Each check verifies ❯ is present AND output hasn't changed since the
// previous check.  Multiple checks catch agents that render ❯ early and
// then silently load (no PTY output) — a single check can't distinguish
// "silently loading" from "truly idle at prompt".
const PROMPT_STABILITY_CHECKS = 2;
// How many consecutive stability-check failures (prompt visible but still changing)
// before we relax the isStable requirement and send anyway.
const STABILITY_MAX_FAILURES = 3;
// Give up after this.
const AUTOSEND_MAX_WAIT_MS = 45_000;
// After sending, how long to poll terminal output to confirm the prompt appeared.
const PROMPT_VERIFY_TIMEOUT_MS = 5_000;
const PROMPT_VERIFY_POLL_MS = 250;
// How many times to restart the auto-send loop when the prompt echo is not
// confirmed.  Each retry re-runs the full stability-check cycle, so 2 retries
// means 3 total attempts.
const AUTO_SEND_MAX_RETRIES = 2;
const PROMPT_MARKER_SCAN_CHARS = 500;
// 5s covers the typical round-trip from send → pty echo; 40 chars is enough to
// uniquely identify the prompt without risking a false match on short snippets.
const PROMPT_ECHO_HANDOFF_SUPPRESS_MS = 5_000;

/** Automatic sends also check the fresh screen for dialogs that have not been analyzed yet. */
const isQuestionBlockingAutoSend = (agentId: string, tail: string): boolean =>
  isAgentBlockedOnInput(agentId) ||
  (looksLikeQuestion(tail) && !isAgentTrustQuestionAutoHandled(agentId, tail));

export function PromptInput(props: PromptInputProps) {
  // The draft lives in the store (persisted across restarts) as well as in this
  // signal.  The signal stays the render source so the textarea keeps its
  // synchronous local feel; `setText` mirrors every change into the store.
  // untrack: a one-time hydration.  The task (and its restored draft) always
  // exists in the store before this component mounts, so re-reading on later
  // store writes would only risk clobbering what the user is typing.
  const [text, setTextSignal] = createSignal(
    untrack(() => store.tasks[props.taskId]?.promptDraft) ?? '',
  );
  const setText = (value: string): void => {
    setTextSignal(value);
    setTaskPromptDraft(props.taskId, value);
  };
  const [sending, setSending] = createSignal(false);
  // A suspended agent has no process to send to. Unlike a detected question,
  // this cannot stick: Resume in the agent's pane always ends it.
  const suspended = () => isAgentSuspended(store.agents[props.agentId]);
  // Keyed by launch: a plan handed to a fresh session can repeat an earlier
  // initial prompt word for word, and that launch has not received it yet.
  const [autoSentInitialPrompt, setAutoSentInitialPrompt] = createSignal<{
    text: string;
    generation: number | undefined;
  } | null>(null);
  const launchGeneration = () => untrack(() => store.agents[props.agentId]?.generation);
  const interruptedPaste = () => store.tasks[props.taskId]?.interruptedPromptPaste;
  const terminalPasteNeedsReview = () => {
    const paste = interruptedPaste();
    return (
      paste?.agentId === props.agentId &&
      paste.generation === store.agents[props.agentId]?.generation
    );
  };
  createEffect(() => {
    if (interruptedPaste() && !terminalPasteNeedsReview())
      setTaskTerminalInputPending(props.taskId, false);
  });
  // The store drops the draft itself once the terminal has submitted the same text.
  createEffect(
    on(
      () => store.tasks[props.taskId]?.promptDraft,
      (draft, previous) => {
        if (!draft && previous && text() === previous) setTextSignal('');
      },
    ),
  );
  // Incremented when promptAppearedInOutput fails so the auto-send createEffect
  // restarts a fresh attempt rather than treating the prompt as delivered.
  const [autoSendRetry, setAutoSendRetry] = createSignal(0);
  let cleanupAutoSend: (() => void) | undefined;
  // Re-read only when the agent (re)starts: a send in this session also marks the
  // agent prompted and must not block its own retry, while a failed resume that
  // falls back to a fresh session (resumed=false) must get the prompt again.
  const deliveredBeforeRestart = createMemo(() => {
    void store.agents[props.agentId]?.generation;
    return untrack(
      () =>
        store.agents[props.agentId]?.resumed === true &&
        (store.tasks[props.taskId]?.promptedAgentIds?.includes(props.agentId) ?? false),
    );
  });

  // Debug: log whenever controlledBy changes (verbose-gated; forwards to /tmp/out via main process)
  createEffect(() => {
    const cb = props.controlledBy;
    const coordBy = props.coordinatedBy;
    if (cb !== undefined || coordBy !== undefined) {
      debug('ctrl', 'controlledBy changed', {
        controlledBy: cb,
        coordinatedBy: coordBy,
        taskId: props.taskId,
        shouldBeDisabled: false,
      });
      // Check actual DOM state after all render effects have run
      setTimeout(() => {
        if (textareaRef) {
          const domDisabled = textareaRef.disabled;
          // The textarea is only hard-disabled for a suspended agent (see the
          // textarea below): typing stays available even while a question is
          // active so the box can't latch permanently uneditable.
          const expected = suspended();
          if (domDisabled !== expected) {
            logWarn('ctrl', 'textarea disabled mismatch — DOM vs expected', {
              domDisabled,
              expected,
              controlledBy: cb,
              taskId: props.taskId,
            });
          } else {
            debug('ctrl', 'textarea disabled matches expected', {
              domDisabled,
              controlledBy: cb,
              taskId: props.taskId,
            });
          }
        }
      }, 0);
    }
  });

  createEffect(() => {
    autoSendRetry(); // track — incremented on failed echo-verification to restart this effect
    cleanupAutoSend?.();
    cleanupAutoSend = undefined;

    const ip = props.initialPrompt?.trim() ?? '';
    if (
      !shouldRendererAutoSendInitialPrompt({
        coordinatedBy: props.coordinatedBy,
        initialPrompt: props.initialPrompt,
        deliveredBeforeRestart: deliveredBeforeRestart(),
      })
    ) {
      return;
    }

    const currentText = text().trim();
    if (currentText && currentText !== ip) return;
    setText(ip);
    setTaskPromptDraftActive(props.taskId, false);
    const agent = store.agents[props.agentId];
    const task = store.tasks[props.taskId];
    // Reading this here re-runs the effect on Resume, which is when a queued
    // prompt can go out; a check inside the timers below would just give up.
    if (isAgentSuspended(agent)) return;
    if (
      agent?.def &&
      task &&
      taskAgentOpensSessionPicker(
        agent.def,
        task,
        agent.resumed,
        agent.id,
        task.agentSessionIds?.[props.agentId],
      )
    ) {
      // Keep the queued instruction editable, but never type it into a picker.
      return;
    }
    const sent = autoSentInitialPrompt();
    if (sent?.text === ip && sent.generation === launchGeneration()) return;

    const taskId = props.taskId;
    const agentId = props.agentId;
    const coordinatedBy = props.coordinatedBy;
    const spawnedAt = Date.now();
    let startupWaitSince: number | undefined = spawnedAt;
    let quiescenceTimer: number | undefined;
    let pendingSendTimer: ReturnType<typeof setTimeout> | undefined;
    let lastRawTail = '';
    let lastNormalized = '';
    // Start stableSince at 0, not Date.now().  Quiescence requires visible
    // content — agents that emit only escape sequences initially (e.g. Copilot
    // CLI entering alternate screen) must not trigger a send before anything
    // meaningful appears.  stableSince is set when the first non-empty
    // normalizeForComparison result is seen and stays updated from there.
    let stableSince = 0;
    let cancelled = false;
    // Counts consecutive stability-check failures where the prompt was visible
    // but the content was still changing (isStable=false).  After
    // STABILITY_MAX_FAILURES attempts we relax the requirement — the agent is
    // already showing its prompt so the content is good enough to send into.
    let stabilityCheckFailures = 0;

    function cleanup() {
      if (cancelled) return;
      cancelled = true;
      offAgentReady(agentId);
      if (pendingSendTimer) {
        clearTimeout(pendingSendTimer);
        pendingSendTimer = undefined;
      }
      if (quiescenceTimer !== undefined) {
        clearInterval(quiescenceTimer);
        quiescenceTimer = undefined;
      }
    }
    cleanupAutoSend = cleanup;

    function isAgentDead() {
      return store.agents[agentId]?.status === 'exited';
    }

    function hasUserTerminalDraft(): boolean {
      const currentTask = store.tasks[taskId];
      return (
        currentTask?.terminalInputPending === true && !currentTask.terminalInputPendingFromQuestion
      );
    }

    function trySend() {
      if (cancelled || sending()) return;
      if (isAgentDead()) {
        cleanup();
        return;
      }
      // Don't tear down the auto-send mechanism if we can't send yet —
      // the quiescence timer needs to stay alive to retry after settling.
      // The visible prompt marker can sit beside a user's unsent text.
      if (isAutoTrustSettling(agentId) || hasUserTerminalDraft()) return;
      const tail = getAgentOutputTail(agentId);
      if (isScreenBlockingAutoSend(tail) || isQuestionBlockingAutoSend(agentId, tail)) return;
      stableSince = Date.now();
      void handleSend('auto');
    }

    // --- FAST PATH: event from markAgentOutput ---
    // Fires when a known prompt pattern (❯, ›) is detected in PTY output.
    // The callback is one-shot (deleted after firing in markAgentOutput),
    // so we re-register when a question guard blocks to keep the fast path alive.
    function onReady() {
      if (cancelled || sending()) return;
      if (
        hasUserTerminalDraft() ||
        isQuestionBlockingAutoSend(agentId, getAgentOutputTail(agentId))
      ) {
        onAgentReady(agentId, onReady);
        return;
      }
      // Don't start stability checks while auto-trust is actively handling a
      // trust/permission dialog — the ❯ in the TUI selection UI is not the
      // agent's main prompt yet.  Re-register; we'll be called again once the
      // agent fires tryFireAgentReadyCallback after the trust flow completes.
      if (isAutoTrustSettling(agentId)) {
        onAgentReady(agentId, onReady);
        return;
      }
      if (isScreenBlockingAutoSend(getAgentOutputTail(agentId))) {
        onAgentReady(agentId, onReady);
        return;
      }

      // Start a series of stability checks.  Some agents (e.g. Claude Code)
      // render ❯ before fully initializing — the marker persists while the
      // agent silently loads (no PTY output).  A single stability check
      // can't catch this, so we require PROMPT_STABILITY_CHECKS consecutive
      // checks to pass (output unchanged + ❯ still present in each).
      if (!pendingSendTimer) {
        startStabilityChecks();
      }
    }

    function startStabilityChecks() {
      stabilityCheckFailures = 0;
      let checksRemaining = PROMPT_STABILITY_CHECKS;
      const elapsed = Date.now() - spawnedAt;
      const recheckDelay =
        store.agents[agentId]?.def?.prompt_ready_delay_ms ?? PROMPT_RECHECK_DELAY_MS;
      const firstDelay = Math.max(recheckDelay, AUTOSEND_MIN_WAIT_MS - elapsed);

      function scheduleCheck(delay: number) {
        const snapshot = normalizeCurrentFrame(getAgentOutputTail(agentId));
        pendingSendTimer = setTimeout(() => {
          pendingSendTimer = undefined;
          if (cancelled || sending()) return;
          const tail = getAgentOutputTail(agentId);
          if (isScreenBlockingAutoSend(tail)) {
            onAgentReady(agentId, onReady);
            return;
          }
          if (hasUserTerminalDraft() || isQuestionBlockingAutoSend(agentId, tail)) {
            onAgentReady(agentId, onReady);
            return;
          }
          if (isAutoTrustSettling(agentId)) {
            onAgentReady(agentId, onReady);
            return;
          }
          const normalized = normalizeCurrentFrame(tail);
          const hasPrompt = /[❯›]/.test(stripAnsi(tail).slice(-PROMPT_MARKER_SCAN_CHARS));
          const isStable = normalized === snapshot;
          if (!hasPrompt || (!isStable && stabilityCheckFailures < STABILITY_MAX_FAILURES)) {
            if (hasPrompt && !isStable) stabilityCheckFailures++;
            onAgentReady(agentId, onReady);
            return;
          }
          // When isStable is false but we've exceeded failure limit, proceed anyway —
          // the prompt is visible and the agent is ready enough.
          checksRemaining--;
          if (checksRemaining <= 0) {
            trySend();
          } else {
            scheduleCheck(recheckDelay);
          }
        }, delay);
      }

      scheduleCheck(firstDelay);
    }

    onAgentReady(agentId, onReady);

    // --- SLOW PATH: quiescence fallback ---
    // Polls every 500ms.  When a prompt marker (❯/›) is visible, kicks off
    // the same stability checks as the fast path (needed when the agent is
    // idle and no new PTY data would trigger the fast-path callback).
    // For agents without recognizable prompt markers, falls through to pure
    // quiescence (1.5s of stable output).
    // eslint-disable-next-line solid/reactivity -- poll the current composer and terminal state
    quiescenceTimer = window.setInterval(() => {
      if (cancelled || sending()) return;
      if (isAgentDead()) {
        cleanup();
        return;
      }
      // Start a fresh readiness window once the user's draft or question is resolved.
      if (hasUserTerminalDraft() || isAgentBlockedOnInput(agentId)) {
        startupWaitSince = undefined;
        lastRawTail = '';
        stableSince = 0;
        clearTimeout(pendingSendTimer);
        pendingSendTimer = undefined;
        return;
      }
      const now = Date.now();
      startupWaitSince ??= now;
      const tail = getAgentOutputTail(agentId);

      // Background/focus-hidden terminals may not populate the renderer tail
      // until the user switches to them. Coordinated sub-task assignments also
      // must not be silently abandoned; the coordinator is waiting for this
      // terminal call to start real work. Timeout is only an abort condition for
      // non-coordinated prompts once output is visible; otherwise keep polling.
      if (
        shouldAbortInitialPromptAfterTimeout({
          elapsedMs: now - startupWaitSince,
          maxWaitMs: AUTOSEND_MAX_WAIT_MS,
          coordinatedBy,
          tail,
        })
      ) {
        cleanup();
        return;
      }
      if (now - spawnedAt < AUTOSEND_MIN_WAIT_MS) return;
      // After auto-trust acceptance, wait for the agent to fully initialize.
      if (isAutoTrustSettling(agentId)) return;

      if (!tail) return;
      if (isScreenBlockingAutoSend(tail)) {
        lastRawTail = tail;
        stableSince = 0;
        return;
      }

      // If a prompt marker is visible, use the fast path's stability checks
      // instead of pure quiescence — they verify ❯ persists AND output is stable.
      // Kick off the checks directly rather than just re-registering a callback,
      // because the agent may be idle (no new PTY data to trigger the callback).
      if (/[❯›]/.test(stripAnsi(tail).slice(-PROMPT_MARKER_SCAN_CHARS))) {
        if (!pendingSendTimer) startStabilityChecks();
        return;
      }

      // Skip expensive normalization if raw tail hasn't changed.
      if (tail === lastRawTail) {
        if (stableSince > 0 && Date.now() - stableSince >= QUIESCENCE_THRESHOLD_MS) {
          if (!isQuestionBlockingAutoSend(agentId, tail)) {
            trySend();
          } else {
            stableSince = Date.now();
          }
        }
        return;
      }
      lastRawTail = tail;

      const normalized = normalizeCurrentFrame(tail);

      // No visible content yet (e.g. only ANSI setup sequences) — don't start
      // the stability clock until something meaningful appears on screen.
      if (!normalized) return;

      if (normalized !== lastNormalized) {
        lastNormalized = normalized;
        stableSince = Date.now();
        return;
      }

      // First time we see non-empty normalized content, start the clock.
      if (stableSince === 0) {
        stableSince = Date.now();
        return;
      }

      if (Date.now() - stableSince < QUIESCENCE_THRESHOLD_MS) return;

      // Output stable long enough — check it's not a question.
      if (isQuestionBlockingAutoSend(agentId, tail)) {
        stableSince = Date.now();
        return;
      }

      trySend();
    }, QUIESCENCE_POLL_MS);
  });

  createEffect(() => {
    const pf = props.prefillPrompt?.trim();
    if (!pf) return;
    setText(pf);
    setTaskPromptDraftActive(props.taskId, true);
    untrack(() => props.onPrefillConsumed?.());
  });

  // --- Staged coordinator notification auto-fire ---
  let autoFireInterval: number | undefined;
  let autoFireAbortController: AbortController | undefined;
  createEffect(() => {
    if (!props.autoSendChildUpdates || !store.mcpOrchestrationEnabled) {
      autoFireAbortController?.abort();
    }
  });
  onCleanup(() => autoFireAbortController?.abort());
  /** Settles the batch that went out, but not a newer one that replaced it meanwhile. */
  async function ackSentBatch(taskId: string, batchId: string) {
    await invoke(IPC.MCP_CoordinatorNotificationAck, { coordinatorTaskId: taskId, batchId });
    if (props.stagedNotification?.batchId === batchId) clearStagedNotification(taskId);
  }

  function executeAutoFire(staged: NonNullable<typeof props.stagedNotification>) {
    if (!props.autoSendChildUpdates || !store.mcpOrchestrationEnabled) return;
    // A newer batch waits its turn: its own interval keeps running, and what this
    // send delivers is taken out of it.
    if (autoFireAbortController) return;
    logWarn('autofire', 'firing notification into coordinator PTY', { taskId: props.taskId });
    if (autoFireInterval !== undefined) {
      clearInterval(autoFireInterval);
      autoFireInterval = undefined;
    }
    const taskId = props.taskId;
    const agentId = props.agentId;
    const generation = launchGeneration();
    const controller = new AbortController();
    autoFireAbortController = controller;
    // `staged` is the live store object: staging a newer batch mid-send merges into it.
    const sent = {
      batchId: staged.batchId,
      text: staged.text,
      notificationIds: [...staged.notificationIds],
    };
    const isSent = (id: string) => sent.notificationIds.includes(id);
    /** The staged batch, if it is this one or a newer one that repeats its updates. */
    const repeatingBatch = () =>
      props.stagedNotification?.notificationIds.some(isSent) ? props.stagedNotification : undefined;
    const holdCanceledBatch = () => {
      const batch = repeatingBatch();
      if (!batch) return;
      // "+ 1 more" counts on top of the kept text, so it needs that text in the composer.
      const isKept = text().trim() === sent.text.trim();
      const added = batch.notificationIds.filter((id) => !isSent(id)).length;
      setStagedNotificationUserEdited(taskId, isKept ? added : 0);
    };
    controller.signal.addEventListener('abort', holdCanceledBatch, { once: true });
    void (async () => {
      try {
        await sendPrompt(taskId, agentId, sent.text, {
          signal: controller.signal,
          stopOnQuestion: true,
        });
        if (controller.signal.aborted) return;
        // Sent: canceling from here on must not hold a newer batch.
        controller.signal.removeEventListener('abort', holdCanceledBatch);
        await ackSentBatch(taskId, sent.batchId);
        if (text().trim() === sent.text.trim()) setText('');
        setTaskPromptDraftActive(taskId, false);
        logWarn('autofire', 'auto-fire succeeded', { taskId });
      } catch (e) {
        if (
          !controller.signal.aborted &&
          (e instanceof AgentInputWaitingError || e instanceof AgentInputBusyError)
        ) {
          // No body was pasted. Give whichever batch is staged now another readiness check.
          startAutoFireInterval();
          return;
        }
        if (e instanceof AgentPromptPastedError) {
          const stagedText = repeatingBatch() && !text() ? sent.text : undefined;
          const recovery = { stagedText, childUpdate: sent };
          if (!holdInterruptedPromptPaste(taskId, agentId, generation, recovery)) return;
          if (stagedText) setTextSignal(store.tasks[taskId]?.promptDraft ?? '');
          if (!controller.signal.aborted)
            showNotification(
              'Check the pasted update in the terminal and press Enter when ready.',
              {
                durationMs: NOTIFICATION_ERROR_MS,
              },
            );
        }
        holdCanceledBatch();
        if (controller.signal.aborted) return;
        logWarn('autofire', 'auto-fire failed', { taskId, err: String(e) });
        console.error('[coordinator] Auto-fire failed:', e);
      } finally {
        controller.signal.removeEventListener('abort', holdCanceledBatch);
        if (autoFireAbortController === controller) autoFireAbortController = undefined;
      }
    })();
  }
  let autoFirePromptMissCount = 0;
  const isAutoFireBlockedOnQuestion = (tail: string) =>
    isQuestionBlockingAutoSend(props.agentId, tail) || isAutoTrustSettling(props.agentId);

  function startAutoFireInterval() {
    const notification = props.stagedNotification;

    if (autoFireInterval !== undefined) {
      clearInterval(autoFireInterval);
      autoFireInterval = undefined;
    }

    if (!notification || !props.autoSendChildUpdates || !store.mcpOrchestrationEnabled) return;
    if (notification.userEdited) {
      logWarn('autofire', 'notification staged but userEdited=true — skipping', {
        taskId: props.taskId,
        batchId: notification.batchId,
      });
      return;
    }

    logWarn('autofire', 'notification staged — starting interval', {
      taskId: props.taskId,
      batchId: notification.batchId,
      autoFireAt: new Date(notification.autoFireAt).toISOString(),
      waitMs: notification.autoFireAt - Date.now(),
    });
    autoFirePromptMissCount = 0;
    let lastIntervalTail = '';

    // eslint-disable-next-line solid/reactivity -- intentional untracked reads in interval
    autoFireInterval = window.setInterval(() => {
      // Use untrack — we intentionally read current values on each tick
      // without subscribing to changes (the outer createEffect handles re-runs).
      const staged = untrack(() => props.stagedNotification);
      if (!staged || staged.userEdited || !store.mcpOrchestrationEnabled) {
        logWarn('autofire', 'interval: notification gone or userEdited — cancelling', {
          taskId: props.taskId,
          gone: !staged,
          userEdited: staged?.userEdited,
        });
        clearInterval(autoFireInterval);
        autoFireInterval = undefined;
        return;
      }
      const rawTail = untrack(() => getAgentOutputTail(props.agentId));
      const currentTail = stripAnsi(rawTail);
      // If the agent produced new output since the last tick it is actively working
      // (e.g. mid-tool-call). Reset the miss counter so a long tool call doesn't
      // accumulate misses and trigger the escalation path prematurely.
      if (currentTail !== lastIntervalTail) {
        autoFirePromptMissCount = 0;
        lastIntervalTail = currentTail;
      }
      const tick = processAutoFireTick({
        staged,
        now: Date.now(),
        controlledBy: untrack(() => store.tasks[props.taskId]?.controlledBy),
        allowPromptlessGrace: props.autoSendChildUpdates || props.controlledBy === 'coordinator',
        questionActive: untrack(() => isAutoFireBlockedOnQuestion(rawTail)),
        menuBlocking: isMenuBlockingAutoSend(rawTail),
        promptDraftActive: hasUserPromptDraft(staged),
        terminalInputPending:
          untrack(() => store.tasks[props.taskId]?.terminalInputPending) === true,
        userActivityHoldUntil: untrack(() => store.tasks[props.taskId]?.userActivityHoldUntil),
        tail: currentTail,
        currentMissCount: autoFirePromptMissCount,
      });

      if (tick.outcome === 'too-soon') {
        debug('autofire', 'interval: waiting for autoFireAt', {
          taskId: props.taskId,
          remainingMs: staged.autoFireAt - Date.now(),
        });
        return;
      }
      if (tick.outcome === 'paused' || tick.outcome === 'waiting') {
        return;
      }
      if (tick.outcome === 'no-prompt') {
        autoFirePromptMissCount = tick.newMissCount;
        const tailSnippet = currentTail.slice(-PROMPT_MARKER_SCAN_CHARS);
        if (autoFirePromptMissCount === 1 || autoFirePromptMissCount % 5 === 0) {
          logWarn('autofire', 'prompt not detected after autoFireAt', {
            taskId: props.taskId,
            batchId: staged.batchId,
            missCount: autoFirePromptMissCount,
            hasPrompt: false,
            tailSnippet: tailSnippet.slice(-120).replace(/\n/g, '↵'),
          });
        }
        if (autoFirePromptMissCount >= 10) {
          const taskId = props.taskId;
          const missCount = autoFirePromptMissCount;
          logWarn('autofire', 'miss threshold reached — escalating to orphaned notification', {
            taskId,
            missCount,
          });
          clearInterval(autoFireInterval);
          autoFireInterval = undefined;
          clearStagedNotification(taskId);
          fireAndForget(IPC.MCP_CoordinatorNotificationDropAck, {
            coordinatorTaskId: taskId,
            batchId: staged.batchId,
          });
        }
        return;
      }
      // tick.outcome === 'fire'
      debug('autofire', 'interval: checking prompt marker', {
        taskId: props.taskId,
        batchId: staged.batchId,
        hasPrompt: true,
      });
      autoFirePromptMissCount = 0;
      executeAutoFire(staged);
    }, 1_000);
  }
  createEffect(startAutoFireInterval);

  onCleanup(() => {
    if (autoFireInterval !== undefined) {
      clearInterval(autoFireInterval);
      autoFireInterval = undefined;
    }
  });

  // When an internal activity lease returns to automation, immediately attempt
  // to fire any pending staged notification rather than waiting up to 1s.
  createEffect(
    on(
      // eslint-disable-next-line solid/reactivity
      [() => props.controlledBy, () => props.stagedNotification] as const,
      ([cb, staged], prev) => {
        const prevCb = prev?.[0];
        if (
          props.autoSendChildUpdates &&
          store.mcpOrchestrationEnabled &&
          cb === 'coordinator' &&
          prevCb === 'human' &&
          staged &&
          !staged.userEdited
        ) {
          const tail = untrack(() => getAgentOutputTail(props.agentId));
          const tick = processAutoFireTick({
            staged,
            now: Date.now(),
            controlledBy: cb,
            allowPromptlessGrace: props.autoSendChildUpdates || cb === 'coordinator',
            questionActive: untrack(() => isAutoFireBlockedOnQuestion(tail)),
            menuBlocking: isMenuBlockingAutoSend(tail),
            promptDraftActive: hasUserPromptDraft(staged),
            terminalInputPending:
              untrack(() => store.tasks[props.taskId]?.terminalInputPending) === true,
            userActivityHoldUntil: untrack(() => store.tasks[props.taskId]?.userActivityHoldUntil),
            tail: stripAnsi(tail),
            currentMissCount: autoFirePromptMissCount,
          });
          if (tick.outcome === 'fire') {
            logWarn('autofire', 'immediate fire on control release', { taskId: props.taskId });
            executeAutoFire(staged);
          }
        }
      },
    ),
  );

  // --- Countdown display for auto-fire ---
  // Uses the parent-provided nowMs signal if available (avoids a duplicate interval).
  const autoFireCountdownText = () => {
    const notification = props.stagedNotification;
    if (!props.autoSendChildUpdates || !notification || notification.userEdited) return null;
    if (!store.mcpOrchestrationEnabled) return 'Agent orchestration is off — ready for review';
    const now = props.nowMs ? props.nowMs() : Date.now();
    if (hasUserPromptDraft(notification)) return 'Queued — waiting for your draft';
    if (store.tasks[props.taskId]?.terminalInputPending) {
      return 'Queued — waiting for terminal input';
    }
    if ((store.tasks[props.taskId]?.userActivityHoldUntil ?? 0) > now) {
      return 'Queued — waiting for idle';
    }
    const remaining = Math.ceil((notification.autoFireAt - now) / 1_000);
    return remaining > 0 ? `Auto-sending in ${remaining}s…` : 'Sending when coordinator is ready…';
  };

  // When the agent shows a question/dialog, block automation so it does not
  // type into the TUI while leaving the user's current focus alone.
  const questionActive = () => isAgentBlockedOnInput(props.agentId);
  const promptPlaceholder = () => {
    if (suspended()) return 'Resume the agent to send a message…';
    if (questionActive()) return 'Agent is waiting for input in terminal…';
    return `Message ${store.agents[props.agentId]?.def?.name ?? 'agent'}…`;
  };
  const isRecentPromptEcho = (tail: string): boolean => {
    const task = store.tasks[props.taskId];
    const lastPrompt = task?.lastPrompt?.trim();
    if (!lastPrompt || !task?.lastInputAt) return false;
    const lastInputAt = Date.parse(task.lastInputAt);
    if (!Number.isFinite(lastInputAt)) return false;
    if (Date.now() - lastInputAt > PROMPT_ECHO_HANDOFF_SUPPRESS_MS) return false;
    const snippet = stripAnsi(lastPrompt).slice(0, 40);
    return Boolean(snippet && stripAnsi(tail).includes(snippet));
  };
  createEffect(
    on(
      // eslint-disable-next-line solid/reactivity
      [questionActive, () => props.controlledBy] as const,
      ([active, controlledBy], prev) => {
        const prevActive = prev?.[0] ?? false;
        // Trigger only when the question becomes newly active (false→true).
        // Do not restart the handoff when the internal activity lease changes while questionActive
        // is still true — activity lease changes can happen before the tail buffer
        // has cleared, which would immediately override the user's terminal answer.
        const questionJustActivated = active && !prevActive;
        const questionJustResolved = !active && prevActive;
        const tail = getAgentOutputTail(props.agentId);
        if (
          questionJustActivated &&
          shouldHandoffCoordinatorQuestion({
            controlledBy,
            questionActive: active,
            agentIdle: isAgentIdle(props.agentId),
            startupBlocking: isStartupBlockingAutoSend(tail),
            autoTrustSettling: isAutoTrustSettling(props.agentId),
            autoTrustHandled: isAgentTrustQuestionAutoHandled(props.agentId, tail),
            recentPromptEcho: isRecentPromptEcho(tail),
          })
        ) {
          markTaskUserActivity(props.taskId);
          if (!store.tasks[props.taskId]?.terminalInputPending) {
            setTaskTerminalInputPendingFromQuestion(props.taskId);
            setTaskTerminalInputPending(props.taskId, true);
          }
          showNotification('Agent needs input. Answer in the terminal when ready.');
        }
        if (questionJustResolved) {
          // Only clear if pending was set by the question handoff and not since
          // overridden by actual terminal typing (which clears the question flag).
          if (store.tasks[props.taskId]?.terminalInputPendingFromQuestion) {
            setTaskTerminalInputPending(props.taskId, false);
          }
        }
      },
    ),
  );
  createEffect(() => {
    const task = store.tasks[props.taskId];
    if (!task?.coordinatedBy || task.controlledBy !== 'human') return;
    if (task.promptDraftActive || task.terminalInputPending || questionActive()) return;
    if ((task.userActivityHoldUntil ?? 0) > Date.now()) return;
    setTaskControl(props.taskId, 'coordinator');
  });

  let textareaRef: HTMLTextAreaElement | undefined;

  function hasUserPromptDraft(staged = props.stagedNotification): boolean {
    return hasUserPromptDraftText(text(), props.autoSendChildUpdates ? staged?.text : undefined);
  }

  onMount(() => {
    props.handle?.({ getText: text, setText });
  });

  // This element is built even in chat mode, where it is never shown. AgentChatView claims
  // the same keys for the composer the user can actually see, so stand aside while it does.
  createEffect(() => {
    if (taskUsesAgentChat(store.tasks[props.taskId])) return;
    const focusKey = `${props.taskId}:prompt`;
    const actionKey = `${props.taskId}:send-prompt`;
    const focus = () => textareaRef?.focus();
    const send = () => handleSend();
    registerFocusFn(focusKey, focus);
    registerAction(actionKey, send);
    onCleanup(() => {
      unregisterFocusFn(focusKey, focus);
      unregisterAction(actionKey, send);
    });
  });

  onCleanup(() => {
    cleanupAutoSend?.();
    cleanupAutoSend = undefined;
    sendAbortController?.abort();
  });

  let sendAbortController: AbortController | undefined;

  /** The child update that a message repeats word for word: the staged one, or the last one pasted. */
  function childUpdateSentAs(message: string): SentChildUpdate | undefined {
    const staged = props.autoSendChildUpdates ? props.stagedNotification : undefined;
    const pasted = store.tasks[props.taskId]?.pastedChildUpdate;
    const update = [staged?.userEdited ? undefined : staged, pasted].find(
      (candidate) => candidate?.text.trim() === message,
    );
    if (!update) return undefined;
    const { batchId, notificationIds, text } = update;
    return { batchId, notificationIds: [...notificationIds], text };
  }

  async function handleSend(mode: 'manual' | 'auto' = 'manual') {
    if (sending() || suspended()) return;
    const taskId = props.taskId;
    const agentId = props.agentId;
    if (isLandedTaskState(store.tasks[taskId]?.landingState) || terminalPasteNeedsReview()) return;
    // Auto-trust suppresses its dialog in the question state while it handles the selection.
    if (isAutoTrustSettling(props.agentId)) return;
    if (mode === 'auto') {
      const tail = getAgentOutputTail(props.agentId);
      if (isScreenBlockingAutoSend(tail) || isQuestionBlockingAutoSend(props.agentId, tail)) return;
    } else if (questionActive()) {
      return;
    }
    const cleanupAttempt = cleanupAutoSend;
    if (mode === 'manual') {
      cleanupAttempt?.();
      cleanupAutoSend = undefined;
    }

    const sentText = text();
    const val = sentText.trim();
    if (!val && mode === 'auto') return;
    if (mode === 'manual') markTaskUserActivity(props.taskId);
    const initialPromptSnapshot = props.initialPrompt?.trim();
    const sendGeneration = launchGeneration();
    // Read now: a newer batch staged while this one is typed merges into the same object.
    const childUpdate = childUpdateSentAs(val);

    setSending(true);
    try {
      if (!val) {
        const written = await invoke<false | undefined>(IPC.WriteToAgent, {
          taskId: props.taskId,
          agentId: props.agentId,
          data: '\r',
          stopOnQuestion: true,
        });
        if (written === false) throw new Error('Another prompt is being delivered.');
        setTaskLastInputAt(props.taskId);
        return;
      }

      sendAbortController?.abort();
      sendAbortController = new AbortController();
      const { signal } = sendAbortController;
      const shouldAckInitialPrompt = shouldAckInitialPromptDelivery({
        coordinatedBy: props.coordinatedBy,
        initialPrompt: initialPromptSnapshot,
        sentText: val,
      });
      // Snapshot tail before send for verification comparison.
      const preSendTail = getAgentOutputTail(props.agentId);
      await sendPrompt(taskId, agentId, val, { stopOnQuestion: true });
      // Only what the user sends by hand: "remember that…" also saves a note.
      if (mode === 'manual') void rememberFromPrompt(taskId, val);

      if (mode === 'auto') {
        cleanupAttempt?.();
        // Wait for the prompt to appear in output before marking it delivered.
        const appeared = await pollUntilPromptAppearsInOutput(
          props.agentId,
          val,
          preSendTail,
          signal,
          getAgentOutputTail,
          PROMPT_VERIFY_TIMEOUT_MS,
          PROMPT_VERIFY_POLL_MS,
        );
        const outcome = resolveAutoSendVerifyOutcome({
          appeared,
          aborted: signal.aborted,
          retryCount: untrack(autoSendRetry),
          maxRetries: AUTO_SEND_MAX_RETRIES,
        });
        if (outcome === 'retry' || outcome === 'giveup') {
          // The echo was never confirmed — Codex likely received the prompt
          // during a mid-startup redraw and discarded it.  `sendPrompt` already
          // cleared the queued `initialPrompt`, so on a retry we restore it and
          // bump the retry counter in one batch: restoring re-arms this
          // createEffect (which keys off props.initialPrompt) and restores the
          // "Waiting to send prompt…" status; batching the two tracked writes
          // re-runs the effect exactly once.  On giveup we clear it for good so
          // a stray effect re-run can't fire again.  Either way the text stays
          // in the field so the user can send manually.
          // A relaunch that resumed a conversation (such as going back to the
          // planning session) is not the one the prompt was queued for; a fresh
          // fallback launch still is.
          const resumedElsewhere =
            launchGeneration() !== sendGeneration &&
            untrack(() => store.agents[props.agentId]?.resumed) === true;
          if (outcome === 'retry' && !resumedElsewhere) {
            batch(() => {
              if (initialPromptSnapshot) setInitialPrompt(props.taskId, initialPromptSnapshot);
              setAutoSendRetry((n) => n + 1);
            });
          } else {
            clearInitialPrompt(props.taskId);
          }
          return;
        }
        // 'aborted' falls through: the box unmounted after `sendPrompt` had
        // already written the prompt, so it is cleared like a delivered one.
      }

      // No abort check here: `sending()` rules out a superseding send, so the
      // only abort is unmount, and the prompt is already delivered — the stored
      // draft must still be cleared or it reappears when the box reopens.
      setTaskPromptDraftActive(props.taskId, false);
      if (initialPromptSnapshot && val === initialPromptSnapshot) {
        setAutoSentInitialPrompt({ text: initialPromptSnapshot, generation: sendGeneration });
      }
      if (shouldAckInitialPrompt) {
        invoke(IPC.MCP_CoordinatedTaskPromptDelivered, { taskId: props.taskId }).catch(() => {});
      }
      const staged = props.autoSendChildUpdates ? props.stagedNotification : undefined;
      if (childUpdate) {
        settleChildUpdate(taskId, childUpdate);
      } else if (staged && staged.notificationIds.length > 0) {
        // User sent their own message while a coordinator notification was pending.
        // Clear locally so stale staged text can't re-fire on the next autofire tick,
        // then reschedule the re-stage timer so notifications reappear after the delay.
        clearStagedNotification(props.taskId);
        invoke(IPC.MCP_CoordinatorRestageAfterUserSend, {
          coordinatorTaskId: props.taskId,
        }).catch(() => {});
      }
      props.onSend?.(val);
      // The box stays editable while the prompt goes out: whatever was typed
      // meanwhile is the next message, so only what was sent goes.
      const current = untrack(text);
      const left = current.startsWith(sentText)
        ? current.slice(sentText.length).trimStart()
        : current;
      setText(left);
      setTaskPromptDraftActive(props.taskId, hasUserPromptDraft());
      // A box shown only for a staged draft or a queued plan goes once it is
      // sent, back to the terminal-only layout the user chose in Settings,
      // unless it holds the next message, which would vanish with it. The
      // reveal ends with the send whatever the setting, so turning the setting
      // off later hides this box too.
      if (!left.trim()) {
        const wasRevealed = store.tasks[props.taskId]?.promptInputRevealed === true;
        concealTaskPromptInput(props.taskId);
        if (wasRevealed && !store.showPromptInput && isPanelFocused(props.taskId, 'prompt')) {
          setTaskFocusedPanel(props.taskId, 'ai-terminal');
        }
      }
    } catch (e) {
      if (mode === 'auto') {
        if (e instanceof AgentInputWaitingError || e instanceof AgentInputBusyError) return;
        cleanupAttempt?.();
      }
      console.error('Failed to send prompt:', e);
      if (e instanceof AgentPromptPastedError) {
        if (
          !holdInterruptedPromptPaste(taskId, agentId, sendGeneration, {
            initialText: initialPromptSnapshot === val ? val : undefined,
            childUpdate,
          })
        )
          return;
        showNotification(
          'The pasted prompt may still be in the terminal, unsent. Check the text and press Enter there to submit it, or clear the line before retrying here.',
          { tone: 'error' },
        );
        return;
      }
      // The text stays in the field for a retry; without a notice the agent just looks like it ignored the prompt.
      showNotification(`Couldn't send prompt: ${errMessage(e)}`, { tone: 'error' });
    } finally {
      setSending(false);
    }
  }

  const staged = () =>
    !!props.autoSendChildUpdates &&
    !!props.stagedNotification &&
    !props.stagedNotification.userEdited;

  return (
    <div
      class="focusable-panel prompt-input-panel"
      data-panel-focused={isPanelFocused(props.taskId, 'prompt') ? 'true' : 'false'}
      style={{
        display: 'flex',
        height: '100%',
        padding: '4px 6px',
        'border-radius': 'var(--radius-lg)',
      }}
    >
      <div style={{ position: 'relative', flex: '1', display: 'flex' }}>
        <Show when={staged()}>
          <div
            style={{
              position: 'absolute',
              top: '4px',
              left: '8px',
              'font-size': '11px',
              color: theme.accentLabel,
              background: `color-mix(in srgb, ${theme.accent} 13%, transparent)`,
              padding: '1px 6px',
              'border-radius': 'var(--radius-xs)',
              'pointer-events': 'none',
              'z-index': '1',
            }}
          >
            {store.mcpOrchestrationEnabled ? 'Staged for auto-send' : 'Ready for review'}
          </div>
        </Show>
        {/* Shown with the staged label, in the strip reserved for it, so it never narrows the box. */}
        <Show when={autoFireCountdownText()}>
          {(countdown) => (
            <div
              style={{
                position: 'absolute',
                top: '4px',
                right: '8px',
                // Clear of the staged label's longest text, "Staged for auto-send".
                left: '150px',
                'text-align': 'right',
                overflow: 'hidden',
                'text-overflow': 'ellipsis',
                'white-space': 'nowrap',
                'font-size': '11px',
                color: theme.fgSubtle,
                padding: '1px 0',
                'pointer-events': 'none',
                'z-index': '1',
              }}
            >
              {countdown()}
            </div>
          )}
        </Show>
        <textarea
          class="prompt-textarea"
          classList={{ 'prompt-textarea--labelled': !!staged() }}
          ref={(el) => {
            textareaRef = el;
            props.ref?.(el);
          }}
          rows={3}
          value={text()}
          disabled={suspended()}
          // Intentionally NOT disabled while a question is active: typing is
          // harmless (nothing leaves the box until handleSend, which still
          // guards on questionActive()).  Hard-disabling here could latch the
          // box permanently uneditable if question-detection ever sticks true —
          // the dimmed style + placeholder below still signal "answer in
          // terminal", and the send button/Enter remain blocked.
          onInput={(e) => {
            const val = e.currentTarget.value;
            setText(val);
            markTaskUserActivity(props.taskId);
            setTaskPromptDraftActive(props.taskId, hasUserPromptDraft());
          }}
          onKeyDown={(e) => {
            // Enter that confirms an IME conversion must not send the prompt.
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              // Held down since a choice in the command palette, it would send the draft.
              if (!e.repeat) handleSend();
            }
          }}
          placeholder={promptPlaceholder()}
          style={{
            flex: '1',
            background: theme.bgInput,
            border: staged()
              ? `1px solid color-mix(in srgb, ${theme.accent} 38%, transparent)`
              : `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-lg)',
            padding: '6px 36px 6px 10px',
            color: theme.fg,
            'font-size': sf(13),
            'font-family': "'JetBrains Mono', monospace",
            resize: 'none',
            outline: 'none',
            opacity: questionActive() || suspended() ? '0.5' : '1',
          }}
        />
        <button
          class="prompt-send-btn"
          type="button"
          disabled={!text().trim() || questionActive() || suspended() || terminalPasteNeedsReview()}
          onClick={() => handleSend()}
          style={{
            position: 'absolute',
            right: '6px',
            bottom: '6px',
            width: '24px',
            height: '24px',
            'border-radius': '50%',
            border: 'none',
            background: text().trim() ? theme.accent : theme.bgHover,
            color: text().trim() ? theme.accentText : theme.fgSubtle,
            cursor: text().trim() ? 'pointer' : 'default',
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            padding: '0',
            transition:
              'background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out)',
          }}
          title={
            terminalPasteNeedsReview() ? 'Submit or clear the draft in the terminal' : 'Send prompt'
          }
        >
          <ArrowUpIcon size={14} />
        </button>
        <Show
          when={
            props.autoSendChildUpdates &&
            !!props.stagedNotification?.userEdited &&
            (props.stagedNotification?.hiddenCompletionCount ?? 0) > 0
          }
        >
          <div
            style={{
              position: 'absolute',
              bottom: '40px',
              right: '6px',
              'font-size': '11px',
              color: theme.fgSubtle,
              background: theme.bgHover,
              padding: '2px 6px',
              'border-radius': 'var(--radius-xs)',
            }}
          >
            + {props.stagedNotification?.hiddenCompletionCount} more task(s) completed
          </div>
        </Show>
      </div>
    </div>
  );
}
