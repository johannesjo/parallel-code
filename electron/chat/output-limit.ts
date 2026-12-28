/** Most characters of one command's output a chat keeps. Above the 30,000 where
 *  Claude Code cuts a command's output itself, so that is not cut twice. */
const MAX_OUTPUT_CHARS = 40_000;
// Plain ASCII: one wider character would double the memory of the whole string.
const OUTPUT_CUT = '[Earlier output cut]\n';

/**
 * The end of a command's output, marked when its start was cut. Streamed output can be
 * appended to the result and passed in again: the old mark goes with what is cut next.
 */
export function keepOutputEnd(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  const end = output.slice(OUTPUT_CUT.length - MAX_OUTPUT_CHARS);
  // A slice keeps the whole string it came from in memory; decoding a buffer copies it.
  return Buffer.from(OUTPUT_CUT + end).toString();
}
