import { stripAnsi } from './prompt-detect.js';

/** Agents one agent can consult; each runs headless with the user's own login. */
export type ConsultAgent = 'claude' | 'codex';

export type ConsultState = 'running' | 'answered' | 'failed' | 'cancelled';

/**
 * Whether the asking agent still needs to hear how its consult ended: `pending` until the
 * one-line notice is typed into its terminal, `dropped` when its session ended first.
 */
export type ConsultNotice = 'none' | 'pending' | 'delivered' | 'dropped' | 'failed';

/** Who ended a consult early; `close` is a close of its task, which can still end with the
 *  task kept. */
export type ConsultCanceller = 'agent' | 'user' | 'close';

export interface ConsultView {
  id: string;
  taskId: string;
  callerAgentId: string;
  agent: ConsultAgent;
  question: string;
  state: ConsultState;
  startedAt: number;
  endedAt?: number;
  answer?: string;
  error?: string;
  cancelledBy?: ConsultCanceller;
  notice: ConsultNotice;
}

export const CONSULT_LIMITS = {
  questionChars: 64_000,
  answerChars: 200_000,
  errorChars: 4_000,
  reasonChars: 300,
  runningPerTask: 2,
  runningTotal: 4,
  keptPerTask: 20,
} as const;

export const CONSULT_AGENT_LABELS: Record<ConsultAgent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

/**
 * One line, so it survives a terminal without bracketed paste; the answer itself reaches
 * the agent only as a consult_result value, never as typed text.
 */
export function consultNoticeText(
  consult: Pick<ConsultView, 'id' | 'agent' | 'state' | 'error' | 'cancelledBy'>,
): string {
  const agent = CONSULT_AGENT_LABELS[consult.agent];
  if (consult.state === 'answered')
    return `[Parallel Code] ${agent} answered your consult ${consult.id}. Read the answer with consult_result.`;
  if (consult.cancelledBy === 'close')
    return `[Parallel Code] Your consult ${consult.id} with ${agent} was cancelled because the task was being closed.`;
  if (consult.state === 'cancelled')
    return `[Parallel Code] The user cancelled your consult ${consult.id} with ${agent}.`;
  // CLI stderr is typed into a terminal: escape sequences could end the paste early.
  const reason = stripAnsi(consult.error ?? 'unknown error')
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ')
    .trim();
  return `[Parallel Code] Your consult ${consult.id} with ${agent} failed: ${reason}`;
}
