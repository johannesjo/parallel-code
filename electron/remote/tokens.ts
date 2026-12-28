import type { IncomingMessage } from 'http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { CanvasAgents } from './canvas-agents.js';
import { extractRawToken } from './http-helpers.js';
import type { PhoneAccess } from './phone-access.js';

/** Who a request or socket speaks for, by the token it carries. */
export type TokenClass = 'coordinator' | 'subtask' | 'mobile' | 'paired' | 'canvas';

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

  return {
    token,
    subtaskToken,
    classifyCandidate,
    classifyToken,
    coordinatorTokenFor,
    isCoordinatorAgent,
  };
}
