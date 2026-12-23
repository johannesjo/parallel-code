/** What an agent runs beside its own turn: a sub-agent (or workflow) or a background command. */
export type BackgroundWorkKind = 'subagent' | 'process';

/** One piece of background work as the hook gate knows it, without a clock. */
export interface RunningWork {
  id: string;
  kind: BackgroundWorkKind;
}

/** A running piece of work and since when (epoch ms) the app has seen it run. */
export interface BackgroundWorkItem extends RunningWork {
  since: number;
}

/** Posted by the main process to the renderer whenever an agent's background work changes. */
export interface AgentBackgroundWork {
  agentId: string;
  work: BackgroundWorkItem[];
}

const KINDS: ReadonlySet<unknown> = new Set<BackgroundWorkKind>(['subagent', 'process']);

function isItem(value: unknown): value is BackgroundWorkItem {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    KINDS.has(v.kind) &&
    typeof v.since === 'number' &&
    Number.isFinite(v.since)
  );
}

/** Shape check at the renderer's IPC boundary. */
export function isAgentBackgroundWork(value: unknown): value is AgentBackgroundWork {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.agentId === 'string' && Array.isArray(v.work) && v.work.every(isItem);
}

/**
 * Stamps each agent's running work with the time it was first seen, and says
 * what changed: the agent's whole list when it differs from the last one
 * reported, undefined when it does not. A new launch of an agent starts afresh,
 * so work a killed launch left behind is cleared by its successor's first event.
 */
export function createBackgroundWorkClock(
  now: () => number,
): (
  agentId: string,
  launchId: string,
  running: readonly RunningWork[],
) => BackgroundWorkItem[] | undefined {
  const agents = new Map<string, { launchId: string; work: BackgroundWorkItem[] }>();
  return (agentId, launchId, running) => {
    const previous = agents.get(agentId);
    const before = previous?.launchId === launchId ? previous.work : [];
    const at = now();
    const work = running.map(
      (item) =>
        before.find((seen) => seen.id === item.id && seen.kind === item.kind) ?? {
          ...item,
          since: at,
        },
    );
    const reported = previous?.work ?? [];
    const changed =
      work.length !== reported.length || work.some((item, index) => item !== reported[index]);
    if (work.length === 0) agents.delete(agentId);
    else agents.set(agentId, { launchId, work });
    return changed ? work : undefined;
  };
}
