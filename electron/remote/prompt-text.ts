import { MAX_PROJECT_CHAT_MESSAGE_CHARS } from './protocol.js';

/** Checks the text that a phone or a coordinator sends to an agent. */
const MAX_REST_PROMPT_BYTES = 16 * 1024;

function sanitizePromptText(prompt: string): string {
  return (
    prompt
      // eslint-disable-next-line no-control-regex -- REST prompts are written to a PTY.
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
  );
}

export function validateRestPrompt(
  value: unknown,
  required: boolean,
): string | undefined | { error: string } {
  if (value === undefined) {
    return required ? { error: 'prompt must be a non-empty string' } : undefined;
  }
  if (typeof value !== 'string')
    return { error: required ? 'prompt must be a non-empty string' : 'prompt must be a string' };
  const sanitized = sanitizePromptText(value);
  if (!sanitized) return required ? { error: 'prompt must be a non-empty string' } : undefined;
  if (Buffer.byteLength(sanitized, 'utf8') > MAX_REST_PROMPT_BYTES) {
    return { error: `prompt must be ${MAX_REST_PROMPT_BYTES} bytes or fewer` };
  }
  return sanitized;
}

/** A phone's message to Project chat: line breaks kept, other control characters dropped. */
export function projectChatMessage(value: unknown): string | { error: string } {
  if (typeof value !== 'string') return { error: 'text must be a non-empty string' };
  const text = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- written to Project chat's terminal.
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ')
    .trim();
  if (!text) return { error: 'text must be a non-empty string' };
  if (text.length > MAX_PROJECT_CHAT_MESSAGE_CHARS)
    return { error: `text must be ${MAX_PROJECT_CHAT_MESSAGE_CHARS} characters or fewer` };
  return text;
}
