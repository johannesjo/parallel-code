import { Channel, invoke } from './ipc';
import { IPC } from '../../electron/ipc/channels';
import { askCodeEnvFile } from '../../electron/shared/ask-code-models';
import {
  CHANGE_TOUR_CODE_TIMEOUT_MS,
  CHANGE_TOUR_TIMEOUT_MS,
} from '../../electron/shared/change-tour-limits';
import { store } from '../store/store';
import { effortToSend } from './ask-code-model';
import { projectIdForPath, taskIdForPath } from '../store/project-path';
import { errMessage, info as logInfo, warn as logWarn } from './log';
import { PROVIDER_ERROR_CHARS, providerFailureMessage } from './provider-error';

interface TourMessage {
  type: 'chunk' | 'error' | 'done';
  text?: string;
  exitCode?: number;
}

/** A tour is a handful of short stops; anything larger is a runaway response. */
const MAX_RESPONSE_CHARS = 40_000;
/** Let the backend's own timeout report first, and cover lost IPC events. */
const DEADLINE_SLACK_MS = 5000;

/**
 * Whether a tour of a task may read its code. MiniMax answers from the prompt
 * alone, and Codex does not read a Docker task's files (its shell could read
 * the whole computer): a change tour then tours the diff alone, and an area
 * tour cannot start.
 */
export function canReadTaskCode(provider: string, dockerMode: boolean | undefined): boolean {
  return provider === 'claude' || (provider === 'codex' && !dockerMode);
}

export interface ChangeTourRequest<T> {
  prompt: string;
  cwd: string;
  /** Lets the provider read the worktree, read-only: a slower, costlier run. */
  readsCode: boolean;
  /** Which request of the tour this is, for the timing log. */
  part: number;
  parts: number;
  onElapsed: (seconds: number) => void;
  onReceiving: () => void;
  /** Provider stderr arrives before `done`, so it can be shown while waiting. */
  onProviderError: (message: string) => void;
  /** Reads the whole response; a throw fails the request with its message. */
  parse: (response: string) => T;
  onResult: (value: T) => void;
  onFail: (message: string) => void;
}

/**
 * Runs one streamed change tour request. A tour of a large diff chains several,
 * so caps, the deadline, cancellation and the timing log live here once.
 * Returns the cancel function; a cancelled request reports nothing.
 */
export function startChangeTourRequest<T>(options: ChangeTourRequest<T>): () => void {
  const requestId = crypto.randomUUID();
  const channel = new Channel<TourMessage>();
  const provider = store.askCodeProvider;
  // Empty means "let the CLI choose"; the handler only accepts a real model or none.
  const model = store.askCodeModel || undefined;
  const startedAt = Date.now();
  const timeoutMs = options.readsCode ? CHANGE_TOUR_CODE_TIMEOUT_MS : CHANGE_TOUR_TIMEOUT_MS;
  let active = true;
  let response = '';
  let providerError = '';
  let firstOutputMs: number | null = null;
  let outcome = 'cancelled';
  let timingLogged = false;
  options.onElapsed(0);
  const ticker = setInterval(
    () => options.onElapsed(Math.floor((Date.now() - startedAt) / 1000)),
    1000,
  );
  const deadline = setTimeout(
    () =>
      fail(
        'timeout',
        `Tour part ${options.part} did not finish within ${options.readsCode ? 'ten' : 'five'} minutes. Check the code Q&A provider in Settings, then try again.`,
      ),
    timeoutMs + DEADLINE_SLACK_MS,
  );

  function cleanup(): void {
    clearInterval(ticker);
    clearTimeout(deadline);
    channel.dispose();
    if (timingLogged) return;
    timingLogged = true;
    // Sizes and durations only — code and card text never reach the log.
    logInfo('changeTour', 'Tour request finished', {
      requestId,
      provider,
      part: options.part,
      parts: options.parts,
      promptChars: options.prompt.length,
      responseChars: response.length,
      firstOutputMs,
      durationMs: Date.now() - startedAt,
      outcome,
    });
  }

  function cancel(): void {
    cleanup();
    if (!active) return;
    active = false;
    void invoke(IPC.CancelAskAboutCode, { requestId }).catch((error) =>
      logWarn('changeTour', 'Could not cancel tour', { error }),
    );
  }

  function fail(reason: string, message: string): void {
    if (!active) return;
    outcome = reason;
    cancel();
    options.onFail(message);
  }

  function settle(exitCode: number | undefined): void {
    active = false;
    let value: T;
    try {
      if (exitCode !== 0)
        throw new Error(
          providerFailureMessage(providerError, response, 'The tour provider failed. Try again.'),
        );
      value = options.parse(response);
    } catch (error) {
      outcome = 'failed';
      cleanup();
      options.onFail(errMessage(error));
      return;
    }
    outcome = 'completed';
    cleanup();
    options.onResult(value);
  }

  channel.onmessage = (message) => {
    if (!active) return;
    if (message.type === 'chunk') {
      if (message.text) {
        firstOutputMs ??= Date.now() - startedAt;
        options.onReceiving();
      }
      response += message.text ?? '';
      if (response.length > MAX_RESPONSE_CHARS)
        fail('response-too-long', 'The tour response was too long. Try again.');
    } else if (message.type === 'error') {
      providerError = (providerError + (message.text ?? '')).slice(0, PROVIDER_ERROR_CHARS);
      options.onProviderError(providerError);
    } else if (message.type === 'done') {
      settle(message.exitCode);
    }
  };

  void invoke(IPC.AskAboutCode, {
    requestId,
    purpose: options.readsCode ? 'tour-code' : 'tour',
    prompt: options.prompt,
    cwd: options.cwd,
    onOutput: channel,
    provider,
    model,
    effort: effortToSend(provider, model ?? ''),
    envFile: askCodeEnvFile(provider, store.agentEnvFiles),
    projectId: projectIdForPath(options.cwd),
    taskId: taskIdForPath(options.cwd),
  }).catch((error) => {
    if (!active) return;
    active = false;
    outcome = 'failed';
    cleanup();
    options.onFail(errMessage(error));
  });
  return cancel;
}
