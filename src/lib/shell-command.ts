/** The command in a `!` message, as the terminal reads it: the rest of the text after the bang. */
export function shellCommand(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed.startsWith('!') ? trimmed.slice(1).trim() : undefined;
}
