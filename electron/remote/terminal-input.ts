import type { InputCommand } from './protocol.js';
import { writeToAgent } from '../ipc/pty.js';

/** Give the TUI a read of its own for a prefix keystroke before the paste lands. */
const PREFIX_KEY_DELAY_MS = 50;

/** Types what phones send into the agents' terminals, one message per agent at a time. */
export function createTerminalInput() {
  const pendingSubmissions = new Map<string, ReturnType<typeof setTimeout>>();

  function send(msg: InputCommand, reply: (ok: boolean, error?: string) => void): void {
    // Only a message has a draft; a key press comes without `submit`.
    const unavailable = () =>
      reply(
        false,
        `This agent is no longer available.${msg.submit ? ' Your draft has been kept.' : ''}`,
      );
    if (pendingSubmissions.has(msg.agentId)) {
      reply(false, 'Another message is being submitted. Try again in a moment.');
      return;
    }
    const writeText = () => {
      try {
        writeToAgent(msg.agentId, msg.data);
      } catch {
        unavailable();
        return;
      }
      if (!msg.submit) {
        reply(true);
        return;
      }
      // Let the TUI finish processing pasted text before submitting it.
      const delay = Math.min(500, Math.max(50, msg.data.split('\n').length * 15));
      pendingSubmissions.set(
        msg.agentId,
        setTimeout(() => {
          pendingSubmissions.delete(msg.agentId);
          try {
            writeToAgent(msg.agentId, String.fromCharCode(13));
            reply(true);
          } catch {
            reply(
              false,
              'Text reached the terminal, but submission failed. Check the terminal before retrying.',
            );
          }
        }, delay),
      );
    };
    if (!msg.prefixKey) {
      writeText();
      return;
    }
    try {
      writeToAgent(msg.agentId, msg.prefixKey);
    } catch {
      unavailable();
      return;
    }
    // Keep holding the agent across the gap: the prefix needs its own
    // terminal read to register as a keystroke, and another phone
    // submitting into the shell prompt it opens would run as a command.
    pendingSubmissions.set(
      msg.agentId,
      setTimeout(() => {
        pendingSubmissions.delete(msg.agentId);
        writeText();
      }, PREFIX_KEY_DELAY_MS),
    );
  }

  return {
    send,
    stop: (): void => {
      for (const timer of pendingSubmissions.values()) clearTimeout(timer);
      pendingSubmissions.clear();
    },
  };
}
