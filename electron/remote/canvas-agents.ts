import { randomBytes, timingSafeEqual } from 'crypto';
import { getAgentMeta } from '../ipc/pty.js';
import type { SessionCapabilities } from '../shared/delegation-types.js';
import type { RemoteServer } from './server-options.js';

const CANVAS_MAX_IN_FLIGHT = 4;

/** An agent session that may use its own task's canvas and cards, with the token that proves it. */
export interface CanvasAgent {
  taskId: string;
  token: Buffer;
  isActive?: () => boolean;
  session?: { sessionInstanceId: string; capabilities: SessionCapabilities };
}

export type CanvasAgents = ReturnType<typeof createCanvasAgents>;

export function createCanvasAgents() {
  const canvasAgents = new Map<string, CanvasAgent>();
  const canvasActive = ([agentId, owner]: [
    string,
    { taskId: string; isActive?: () => boolean },
  ]) => (owner.isActive ? owner.isActive() : getAgentMeta(agentId)?.taskId === owner.taskId);
  // Renderer round-trips wait up to 120 s each; a small per-task cap keeps one agent from pinning memory.
  const canvasInFlight = new Map<string, number>();
  function acquireCanvasSlot(key: string): (() => void) | undefined {
    const count = canvasInFlight.get(key) ?? 0;
    if (count >= CANVAS_MAX_IN_FLIGHT) return;
    canvasInFlight.set(key, count + 1);
    return () => {
      const remaining = (canvasInFlight.get(key) ?? 1) - 1;
      if (remaining > 0) canvasInFlight.set(key, remaining);
      else canvasInFlight.delete(key);
    };
  }
  const canvasOwner = (candidate: string | null) =>
    [...canvasAgents].find(([, owner]) => {
      const incoming = Buffer.from(candidate ?? '');
      return incoming.length === owner.token.length && timingSafeEqual(incoming, owner.token);
    });

  const register: RemoteServer['registerCanvasAgent'] = (taskId, agentId, isActive, session) => {
    const existing = canvasAgents.get(agentId);
    if (
      existing?.taskId === taskId &&
      existing.session?.sessionInstanceId === session?.sessionInstanceId
    )
      return existing.token.toString();
    const secret = randomBytes(24).toString('base64url');
    canvasAgents.set(agentId, { taskId, token: Buffer.from(secret), isActive, session });
    return secret;
  };

  const sessionAgents: RemoteServer['getSessionAgents'] = () =>
    [...canvasAgents].flatMap(([agentId, record]) =>
      record.session && canvasActive([agentId, record])
        ? [{ agentId, taskId: record.taskId, ...record.session }]
        : [],
    );

  return {
    register,
    remove: (agentId: string) => canvasAgents.delete(agentId),
    get: (agentId: string) => canvasAgents.get(agentId),
    ownerOf: canvasOwner,
    isActive: canvasActive,
    acquireSlot: acquireCanvasSlot,
    sessionAgents,
    hasActive: () => [...canvasAgents].some(canvasActive),
  };
}
