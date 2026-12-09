/**
 * Adds up, per id, how long something had focus across separate visits. One
 * id runs at a time; starting another stops the running one.
 */
export function createFocusClock() {
  const spent = new Map<string, number>();
  let running: { id: string; since: number } | null = null;

  function spentMs(id: string): number {
    const base = spent.get(id) ?? 0;
    return running?.id === id ? base + Date.now() - running.since : base;
  }

  function stop(): void {
    if (!running) return;
    spent.set(running.id, spentMs(running.id));
    running = null;
  }

  return {
    spentMs,
    stop,
    start(id: string): void {
      stop();
      running = { id, since: Date.now() };
    },
    /** Forget the ids `keep` rejects, so the count doesn't grow without bound. */
    prune(keep: (id: string) => boolean): void {
      for (const id of spent.keys()) if (!keep(id)) spent.delete(id);
    },
  };
}
