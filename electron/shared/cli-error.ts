/**
 * What a CLI says about a failure, on one line. Config it quotes is left out: it can hold a
 * token, and the text also reaches the log and the agent that asked.
 */
import { stripAnsi } from './prompt-detect.js';

/** A line of the user's config that a CLI quotes below its error: `1 | model = = "x"`. */
const QUOTED_LINE = /^\s*(?:\d+\s*)?\|/;
/** A value from there that is named in the error: `invalid type: string "x", expected a map`. */
const NAMED_VALUE = /\b(invalid (?:type|value): string )"(?:[^"\\]|\\.)*"/g;

function linesWithoutConfig(text: string): string[] {
  // Forced colours put a code in front of "error".
  return stripAnsi(text)
    .replace(NAMED_VALUE, '$1"…"')
    .split('\n')
    .filter((line) => line.trim() && !QUOTED_LINE.test(line));
}

function onOneLine(lines: readonly string[]): string {
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

/** A message that is about the failure as a whole. */
export function errorMessageLine(message: string): string {
  return onOneLine(linesWithoutConfig(message));
}

/**
 * The reason in all that a CLI printed to stderr. CLIs end a failure with it; earlier lines
 * are progress and warnings. A reason that starts with "error" can go on for several lines,
 * any other is the last line.
 */
export function errorReason(stderr: string): string {
  const lines = linesWithoutConfig(stderr);
  // -1 when no line starts with it, which leaves the last one.
  const start = lines.map((line) => /^error/i.test(line)).lastIndexOf(true);
  return onOneLine(lines.slice(start));
}
