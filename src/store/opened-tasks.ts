// Tasks the user opened in this app run: through `setActiveTask`, which clicks,
// taps and keyboard jumps share. Not a task that became active only because the
// one before it left (`selectActiveNeighborAfterRemoval`), which nobody chose.
// Runtime only: after a restart a scheduled run the user opened is judged again,
// which is safe because every other condition for closing it is re-read.

const opened = new Set<string>();

export function markTaskOpened(taskId: string): void {
  opened.add(taskId);
}

export function wasTaskOpened(taskId: string): boolean {
  return opened.has(taskId);
}
