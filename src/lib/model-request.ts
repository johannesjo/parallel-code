import { IPC } from '../../electron/ipc/channels';
import { askCodeEnvFile } from '../../electron/shared/ask-code-models';
import { MODEL_REQUEST_TIMEOUT_MS, type CheckModelSettings } from '../../electron/shared/checks';
import { Channel, invoke } from './ipc';
import { warn as logWarn } from './log';
import { PROVIDER_ERROR_CHARS, providerFailureMessage } from './provider-error';

interface AskMessage {
  type: 'chunk' | 'error' | 'done';
  text?: string;
  exitCode?: number;
}

/** A review is a short summary and a handful of findings. */
const MAX_RESPONSE_CHARS = 60_000;

export interface ModelRequest {
  result: Promise<string>;
  cancel: () => void;
}

/**
 * One structured call with the project's provider, model and reasoning level:
 * (`purpose: 'checks'`) a suggested check setup, (`purpose: 'task-name'`) a
 * short task title, (`purpose: 'task-block'`) a title and a block of the day's
 * plan, (`purpose: 'review'`) an independent rating of a task's work, (`purpose: 'pr-description'`) a
 * pull request title and description, (`purpose: 'card'`) a card's values, or
 * (`purpose: 'card-layout'`) a card drafted from a description, or
 * (`purpose: 'resources'`) an explanation of one resource sample.
 * Resolves with the response text; rejects on provider failure, a runaway
 * response, or the client deadline.
 */
export function startModelRequest(
  options: {
    prompt: string;
    settings: Pick<CheckModelSettings, 'provider' | 'model' | 'effort'>;
    agentEnvFiles: Record<string, string>;
    /** Whose project env vars the call runs with. */
    projectId: string | undefined;
    /** The task the call counts toward in the Resources panel. */
    taskId: string | undefined;
  } & (
    | { purpose: 'resources'; cwd?: never }
    | {
        purpose:
          | 'checks'
          | 'task-name'
          | 'task-block'
          | 'review'
          | 'pr-description'
          | 'card'
          | 'card-layout';
        cwd: string;
      }
  ),
): ModelRequest {
  const requestId = crypto.randomUUID();
  const channel = new Channel<AskMessage>();
  let active = true;
  let response = '';
  let providerError = '';
  let settle: { resolve: (text: string) => void; reject: (error: Error) => void };
  const result = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Let the backend's own timeout report first, and cover lost IPC events.
  const deadline = setTimeout(
    () => stop(new Error('The model did not finish in time.')),
    MODEL_REQUEST_TIMEOUT_MS + 5000,
  );

  function end(): boolean {
    if (!active) return false;
    active = false;
    clearTimeout(deadline);
    channel.dispose();
    return true;
  }
  function stop(error: Error): void {
    if (!end()) return;
    settle.reject(error);
    void invoke(IPC.CancelAskAboutCode, { requestId }).catch((cancelError: unknown) =>
      logWarn('model', 'Could not cancel the model request', { error: cancelError }),
    );
  }

  channel.onmessage = (message) => {
    if (!active) return;
    if (message.type === 'chunk') {
      response += message.text ?? '';
      if (response.length > MAX_RESPONSE_CHARS) stop(new Error('The response was too long.'));
    } else if (message.type === 'error') {
      providerError = (providerError + (message.text ?? '')).slice(0, PROVIDER_ERROR_CHARS);
    } else if (message.type === 'done' && end()) {
      if (message.exitCode === 0) settle.resolve(response);
      else
        settle.reject(
          new Error(providerFailureMessage(providerError, response, 'The model provider failed.')),
        );
    }
  };

  const { provider, model, effort } = options.settings;
  void invoke(IPC.AskAboutCode, {
    requestId,
    purpose: options.purpose,
    prompt: options.prompt,
    cwd: options.cwd,
    onOutput: channel,
    provider,
    model,
    effort,
    envFile: askCodeEnvFile(provider, options.agentEnvFiles),
    projectId: options.projectId,
    taskId: options.taskId,
  }).catch((error: unknown) => {
    if (end()) settle.reject(error instanceof Error ? error : new Error(String(error)));
  });

  return { result, cancel: () => stop(new Error('Cancelled.')) };
}
