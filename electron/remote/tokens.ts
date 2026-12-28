import type { IncomingMessage } from 'http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { CanvasAgents } from './canvas-agents.js';
import { extractRawToken } from './http-helpers.js';
import type { PhoneAccess } from './phone-access.js';

/** Who a request or socket speaks for, by the token it carries. */
export type TokenClass = 'coordinator' | 'subtask' | 'mobile' | 'paired' | 'canvas';

/**
 * Who a route may be open to. `coordinator-agent` is a coordinator's own agent, whose token
 * proves the X-Coordinator-Id it sends, so every coordinator check may trust that header.
 * `coordinator` is the app-wide token, which never leaves the main process.
 */
export type TokenRole = TokenClass | 'coordinator-agent';

/** Sub-task ownership proof: the per-task done token must match exactly. */
export function doneTokenMatches(
  req: IncomingMessage,
  expected: string | null | undefined,
): boolean {
  const incoming = req.headers['x-done-token'];
  return Boolean(
    expected &&
    typeof incoming === 'string' &&
    Buffer.byteLength(incoming) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(incoming), Buffer.from(expected)),
  );
}

export type Tokens = ReturnType<typeof createTokens>;

/** This run's tokens for the desktop's own agents, and the check that tells every token apart. */
export function createTokens(phones: PhoneAccess, canvasAgents: CanvasAgents) {
  const token = randomBytes(24).toString('base64url');
  const subtaskToken = randomBytes(24).toString('base64url');
  const tokenBuf = Buffer.from(token);
  const subtaskTokenBuf = Buffer.from(subtaskToken);

  function classifyCandidate(candidate: string | null | undefined): TokenClass | null {
    if (!candidate) return null;
    const buf = Buffer.from(candidate);
    if (buf.length === tokenBuf.length && timingSafeEqual(buf, tokenBuf)) return 'coordinator';
    if (buf.length === subtaskTokenBuf.length && timingSafeEqual(buf, subtaskTokenBuf))
      return 'subtask';
    if (phones.isMobileToken(buf)) return 'mobile';
    if (phones.isPairedToken(createHash('sha256').update(buf).digest())) return 'paired';
    if (canvasAgents.ownerOf(candidate)) return 'canvas';
    return null;
  }

  function classifyToken(req: IncomingMessage): TokenClass | null {
    return classifyCandidate(extractRawToken(req, true));
  }

  /** Each coordinator agent gets a token derived from the app secret and its own task ID. The
   *  secret stays in the main process, so an agent cannot claim another coordinator's ID. */
  function coordinatorTokenFor(coordinatorTaskId: string): string {
    return createHmac('sha256', tokenBuf).update(coordinatorTaskId).digest('base64url');
  }

  /** Whether the bearer is the agent token issued to the coordinator its X-Coordinator-Id names. */
  function isCoordinatorAgent(req: IncomingMessage, candidate: string | null): boolean {
    const coordinatorId = req.headers['x-coordinator-id'];
    if (typeof coordinatorId !== 'string' || !coordinatorId || !candidate) return false;
    const expected = Buffer.from(coordinatorTokenFor(coordinatorId));
    const buf = Buffer.from(candidate);
    return buf.length === expected.length && timingSafeEqual(buf, expected);
  }

  function roleOf(req: IncomingMessage, candidate: string | null): TokenRole | null {
    return isCoordinatorAgent(req, candidate) ? 'coordinator-agent' : classifyCandidate(candidate);
  }

  return {
    token,
    subtaskToken,
    classifyCandidate,
    classifyToken,
    coordinatorTokenFor,
    roleOf,
  };
}
