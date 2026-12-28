// Quiescence: how often to snapshot and how long output must be stable.
export const QUIESCENCE_POLL_MS = 500;
export const QUIESCENCE_THRESHOLD_MS = 1_500;
// Never auto-send before this (agent still booting).
export const AUTOSEND_MIN_WAIT_MS = 500;
// After detecting the agent's prompt (❯/›), wait this long and re-verify
// it's still visible before sending.  Catches transient prompt renders
// during initialization (e.g. Claude Code renders ❯ before fully loading).
export const PROMPT_RECHECK_DELAY_MS = 1_500;
// How many consecutive stability checks must pass before auto-sending.
// Each check verifies ❯ is present AND output hasn't changed since the
// previous check.  Multiple checks catch agents that render ❯ early and
// then silently load (no PTY output) — a single check can't distinguish
// "silently loading" from "truly idle at prompt".
export const PROMPT_STABILITY_CHECKS = 2;
// How many consecutive stability-check failures (prompt visible but still changing)
// before we relax the isStable requirement and send anyway.
export const STABILITY_MAX_FAILURES = 3;
// Give up after this.
export const AUTOSEND_MAX_WAIT_MS = 45_000;
// After sending, how long to poll terminal output to confirm the prompt appeared.
export const PROMPT_VERIFY_TIMEOUT_MS = 5_000;
export const PROMPT_VERIFY_POLL_MS = 250;
// How many times to restart the auto-send loop when the prompt echo is not
// confirmed.  Each retry re-runs the full stability-check cycle, so 2 retries
// means 3 total attempts.
export const AUTO_SEND_MAX_RETRIES = 2;
export const PROMPT_MARKER_SCAN_CHARS = 500;
// 5s covers the typical round-trip from send → pty echo; 40 chars is enough to
// uniquely identify the prompt without risking a false match on short snippets.
export const PROMPT_ECHO_HANDOFF_SUPPRESS_MS = 5_000;
