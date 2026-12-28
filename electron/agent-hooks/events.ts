import { error as logError } from '../log.js';
import type { AgentHookEventPayload } from './status.js';

/** A prompt that an agent says it was sent, word for word. */
export interface AgentPromptReport {
  agentId: string;
  taskId: string;
  prompt: string;
}

function createFanOut<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    on(listener: (event: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** One throwing listener must not starve the others or the renderer forward. */
    emit(event: T): void {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (err) {
          logError('agent-hooks', 'hook event listener threw', err);
        }
      }
    },
  };
}

/**
 * Subscribe a main-process consumer (the MCP coordinator) to every hook event
 * the server accepts. The renderer gets the same events over IPC; this is the
 * in-process side of that fan-out. Returns the unsubscribe.
 */
export const { on: onAgentHookEvent, emit: emitAgentHookEvent } =
  createFanOut<AgentHookEventPayload>();

/** The text of submitted prompts. It stays in this process: neither logged nor sent to a window. */
export const { on: onAgentPrompt, emit: emitAgentPrompt } = createFanOut<AgentPromptReport>();
