// The chat sets these itself; the CLI takes the last copy of a repeated flag and
// the SDK puts extra args last, so a user copy would win or break the session.
const APP_OWNED = new Set([
  'resume',
  'session-id',
  'continue',
  'fork-session',
  'print',
  'input-format',
  'output-format',
  'verbose',
  'include-partial-messages',
  'replay-user-messages',
  'permission-mode',
  'permission-prompt-tool',
  'dangerously-skip-permissions',
  'allow-dangerously-skip-permissions',
  'setting-sources',
  'system-prompt',
  'model',
  'effort',
  'mcp-config',
  'strict-mcp-config',
]);

/**
 * Converts a pane's extra CLI flags (as a terminal would get them, e.g.
 * `--chrome` or `--add-dir /x`) into the SDK's `extraArgs` record, which
 * prefixes every key with `--`. A word after a flag is its value.
 * The flags are shared with the pane's terminal, so ones the chat cannot pass
 * (short flags, repeats) or sets itself (--model, --resume…) are left out and
 * listed in `skipped` for the chat to report, instead of refusing to start.
 */
export function sdkExtraArgs(args: readonly string[]): {
  extraArgs: Record<string, string | null>;
  skipped: string[];
} {
  const extraArgs: Record<string, string | null> = {};
  const skipped: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf('=');
    const key = eq > 2 ? arg.slice(2, eq) : arg.slice(2);
    const next = args[i + 1];
    const takesNext = eq <= 2 && next !== undefined && !next.startsWith('-');
    const usable =
      arg.startsWith('--') &&
      arg.length > 2 &&
      !APP_OWNED.has(key) &&
      !Object.prototype.hasOwnProperty.call(extraArgs, key);
    if (!usable) {
      skipped.push(takesNext && arg.startsWith('-') ? `${arg} ${next}` : arg);
      if (takesNext && arg.startsWith('-')) i++;
      continue;
    }
    extraArgs[key] = eq > 2 ? arg.slice(eq + 1) : takesNext ? next : null;
    if (takesNext) i++;
  }
  return { extraArgs, skipped };
}

/** Tells the user which flags a chat left out; undefined when it used them all. */
export function skippedFlagsNote(skipped: readonly string[]): string | undefined {
  if (!skipped.length) return undefined;
  return `Chat left out ${skipped.join(', ')}: it only passes long flags like --chrome, once each, and sets model, permissions and session itself. Right-click the chat and choose Resume with flags… to change them.`;
}
