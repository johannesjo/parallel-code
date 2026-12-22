// Maps a RemoteAgent's status onto a mobile-friendly label + colour, mirroring
// the desktop's StatusDot palette so the overview reads the same on both.
//
// `attention` (renderer-derived) is the primary signal. The status==='exited'
// arm is a defensive fallback: tasks are listed from live PTY sessions, so
// exited agents drop out rather than reaching here — but the branch keeps the
// label correct if that wiring ever changes. Project chat is the exception: it
// is listed while nothing runs, so phone messages can wait for it.

import type { RemoteAgent, RemoteAttentionState } from '../../electron/remote/protocol';

export interface StatusDisplay {
  label: string;
  color: string;
  /** Draw a glow ring — reserved for states that want the user's attention. */
  glow: boolean;
}

// Colours from the desktop's default Parallel Code look, as its StatusDot uses:
// amber = needs input, blue = working, red = error, purple = review,
// green = ready, grey = idle/exited.
const AMBER = '#dfba83';
const BLUE = '#67d9ed';
const RED = '#f08f8a';
const PURPLE = '#c1b0e8';
const GREEN = '#98c9ae';
const GREY = '#7f91a1';

const BY_ATTENTION: Partial<Record<RemoteAttentionState, StatusDisplay>> = {
  needs_input: { label: 'Needs input', color: AMBER, glow: true },
  active: { label: 'Working', color: BLUE, glow: true },
  shell_busy: { label: 'Terminal busy', color: GREY, glow: false },
  error: { label: 'Error', color: RED, glow: true },
  review: { label: 'Review', color: PURPLE, glow: true },
  ready: { label: 'Ready', color: GREEN, glow: false },
};

/** How many messages wait for Project chat; empty when none does. */
export function messagesWait(count: number | undefined): string {
  return count ? `${count} ${count === 1 ? 'message waits' : 'messages wait'}` : '';
}

type StatusInput = Pick<
  RemoteAgent,
  'status' | 'attention' | 'collapsed' | 'suspended' | 'ci' | 'projectChat'
>;

/** Failed PR checks need the user once the agent has stopped; a busier state still wins. */
export function isCiFailed(agent: Omit<StatusInput, 'status'>): boolean {
  return (
    !agent.collapsed &&
    agent.ci === 'failure' &&
    (agent.attention === 'idle' || agent.attention === 'ready')
  );
}

/** The tasks the overview counts, files and filters under "Needs you". */
export function needsYou(agent: Omit<StatusInput, 'status'>): boolean {
  return agent.attention === 'needs_input' || agent.attention === 'error' || isCiFailed(agent);
}

/** `ready` only says nothing failed; the PR checks say whether it can merge yet. */
const READY_BY_CI: Record<NonNullable<RemoteAgent['ci']>, string> = {
  success: 'Ready to merge',
  pending: 'CI running',
  failure: 'Ready',
};

export function agentStatusDisplay(agent: StatusInput): StatusDisplay {
  if (agent.collapsed) return { label: 'Minimized', color: GREY, glow: false };
  if (isCiFailed(agent)) return { label: 'CI failed', color: RED, glow: true };
  // Before the attention states: none of them says that nothing runs until the
  // agent is resumed on the desktop.
  if (agent.suspended) return { label: 'Suspended', color: GREY, glow: false };
  // Project chat may never have started, and "Ready" or "Exited" would say it
  // did; a crash still reads as an error.
  if (agent.projectChat !== undefined && agent.status === 'exited' && agent.attention !== 'error')
    return { label: 'Not running', color: GREY, glow: false };
  if (agent.attention === 'ready' && agent.ci)
    return { label: READY_BY_CI[agent.ci], color: GREEN, glow: false };
  const known = BY_ATTENTION[agent.attention];
  if (known) return known;
  // attention is 'idle' (or unknown): distinguish a live idle agent from an
  // exited one so the overview doesn't mislabel a finished process as idle.
  return agent.status === 'exited'
    ? { label: 'Exited', color: GREY, glow: false }
    : { label: 'Idle', color: GREY, glow: false };
}
